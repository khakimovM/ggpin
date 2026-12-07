import { Logger } from '@nestjs/common';
import { TEST_WEBHOOK_SECRET } from '../../../config/__tests__/test-env';
import type { TgOutboxEnqueuer } from '../../notifications/tg-outbox.enqueuer';
import { BotLifecycleService, WEBHOOK_RETRY_FIRST_DELAY_MS } from '../bot-lifecycle.service';
import { BotSetupService } from '../bot-setup.service';
import { WEBHOOK_CONFIG, bootstrap } from './bot-lifecycle-webhook-helpers';
import { createFakeTelegram, type FakeTelegram } from './fake-telegram-api';

// P11-S7: what a production API restart (deploy, rollback, container restart) does to the live
// webhook. One fake Telegram = one bot token shared by the old and the new process.
// - setWebhook is sent once per boot and never again while that process lives (bot-lifecycle
//   .service.ts, the comment above attempt()); re-sending it on the next boot is what lets a
//   rotated TELEGRAM_WEBHOOK_SECRET or URL take effect, and it is idempotent on Telegram's side.
// - Nothing on the way down or up may drop the updates Telegram is holding for us: no
//   deleteWebhook / close / logOut, no drop_pending_updates, and no long polling (grammY's start()
//   deletes the webhook).

const METHODS_THAT_LOSE_UPDATES = ['deleteWebhook', 'close', 'logOut', 'getUpdates'];

function processOn(fake: FakeTelegram): BotLifecycleService {
  const outbox = { enqueue: jest.fn().mockResolvedValue(undefined) };
  return new BotLifecycleService(
    fake.bot,
    WEBHOOK_CONFIG,
    new BotSetupService(fake.bot, WEBHOOK_CONFIG),
    outbox as unknown as TgOutboxEnqueuer,
  );
}

function expectNothingLost(fake: FakeTelegram): void {
  for (const method of METHODS_THAT_LOSE_UPDATES) expect(fake.callsOf(method)).toHaveLength(0);
  for (const call of fake.callsOf('setWebhook')) {
    expect(call.payload).not.toHaveProperty('drop_pending_updates');
  }
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('BotLifecycleService across an API restart (webhook mode)', () => {
  it('each boot registers the same webhook exactly once; shutdown and restart drop no update', async () => {
    const fake = createFakeTelegram();
    const first = processOn(fake);
    await bootstrap(first);
    expect(fake.callsOf('setWebhook')).toHaveLength(1);

    // A long-running process never re-registers (setup retries and timers included).
    await jest.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(fake.callsOf('setWebhook')).toHaveLength(1);

    await first.beforeApplicationShutdown();
    expectNothingLost(fake);
    const callsAtShutdown = fake.calls.length;

    const second = processOn(fake);
    await bootstrap(second);
    const registrations = fake.callsOf('setWebhook');
    expect(registrations).toHaveLength(2);
    expect(fake.calls.length).toBeGreaterThan(callsAtShutdown);
    for (const call of registrations) {
      expect(call.payload).toEqual({
        url: 'https://api.example.test/api/v1/telegram/webhook',
        secret_token: TEST_WEBHOOK_SECRET,
        allowed_updates: ['message', 'callback_query', 'my_chat_member'],
      });
    }
    await jest.advanceTimersByTimeAsync(6 * 60 * 60 * 1000);
    expect(fake.callsOf('setWebhook')).toHaveLength(2);
    await second.beforeApplicationShutdown();
    expectNothingLost(fake);
  });

  it('a restart while the previous boot was still retrying registers once, then stops', async () => {
    const fake = createFakeTelegram();
    fake.failMethod('setWebhook');
    const first = processOn(fake);
    await bootstrap(first);
    await jest.advanceTimersByTimeAsync(WEBHOOK_RETRY_FIRST_DELAY_MS);
    expect(fake.callsOf('setWebhook')).toHaveLength(2);
    // The old process goes away with a retry pending: the timer must not fire after shutdown.
    await first.beforeApplicationShutdown();
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(fake.callsOf('setWebhook')).toHaveLength(2);

    fake.restoreMethod('setWebhook');
    const second = processOn(fake);
    await bootstrap(second);
    expect(fake.callsOf('setWebhook')).toHaveLength(3);
    await jest.advanceTimersByTimeAsync(60 * 60 * 1000);
    expect(fake.callsOf('setWebhook')).toHaveLength(3);
    await second.beforeApplicationShutdown();
    expectNothingLost(fake);
  });
});
