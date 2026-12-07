import { Logger } from '@nestjs/common';
import { TEST_WEBHOOK_SECRET } from '../../../config/__tests__/test-env';
import type { AppConfig } from '../../../config/config.module';
import type { TelegramBot } from '../bot.provider';
import { TelegramWebhookController } from '../telegram-webhook.controller';

// P11-S7: the X-Telegram-Bot-Api-Secret-Token check is the webhook's real authentication (the
// proxy's Telegram IP filter is only an extra layer, deploy/proxy/Caddyfile). Every near miss is
// the same 404 as an unknown path, and no near miss reaches grammY.

function controllerWith(config: Partial<Record<keyof AppConfig, unknown>>) {
  const handleUpdate = jest.fn().mockResolvedValue(undefined);
  const bot = { isInited: () => true, handleUpdate } as unknown as TelegramBot;
  const status = jest.fn();
  const controller = new TelegramWebhookController(bot, config as unknown as AppConfig);
  const receive = (secret: string | string[] | undefined) =>
    controller.receive(secret, { update_id: 42 }, { status });
  return { handleUpdate, status, receive };
}

const WEBHOOK = { TELEGRAM_BOT_MODE: 'webhook', TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET };

function flipCase(value: string): string {
  return [...value]
    .map((c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
    .join('');
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});
afterEach(() => jest.restoreAllMocks());

describe('TelegramWebhookController secret check (P11-S7)', () => {
  it('the test secret has the production shape: 32+ chars of A-Z a-z 0-9 _ -', () => {
    expect(TEST_WEBHOOK_SECRET).toMatch(/^[A-Za-z0-9_-]{32,256}$/);
  });

  it.each<[string, string | string[] | undefined]>([
    ['missing header', undefined],
    ['empty header', ''],
    ['prefix of the secret', TEST_WEBHOOK_SECRET.slice(0, -1)],
    ['secret plus one char', `${TEST_WEBHOOK_SECRET}x`],
    ['same length, last char changed', `${TEST_WEBHOOK_SECRET.slice(0, -1)}#`],
    ['other letter case', flipCase(TEST_WEBHOOK_SECRET)],
    ['surrounding whitespace', ` ${TEST_WEBHOOK_SECRET} `],
    ['header sent twice (array)', [TEST_WEBHOOK_SECRET, TEST_WEBHOOK_SECRET]],
    ['header sent twice (joined by Node)', `${TEST_WEBHOOK_SECRET}, ${TEST_WEBHOOK_SECRET}`],
  ])('%s -> 404, the update is not processed', async (_label, secret) => {
    const { receive, handleUpdate, status } = controllerWith(WEBHOOK);
    await expect(receive(secret)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(handleUpdate).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  });

  it.each([
    [
      'polling mode',
      { TELEGRAM_BOT_MODE: 'polling', TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET },
    ],
    ['off mode', { TELEGRAM_BOT_MODE: 'off', TELEGRAM_WEBHOOK_SECRET: TEST_WEBHOOK_SECRET }],
    ['webhook mode without a configured secret', { TELEGRAM_BOT_MODE: 'webhook' }],
  ])(
    'the right secret in %s -> 404 (the endpoint does not exist there)',
    async (_label, config) => {
      const { receive, handleUpdate } = controllerWith(config);
      await expect(receive(TEST_WEBHOOK_SECRET)).rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(handleUpdate).not.toHaveBeenCalled();
    },
  );

  it('the exact secret -> 200 { ok: true }, the update is handled once', async () => {
    const { receive, handleUpdate, status } = controllerWith(WEBHOOK);
    await expect(receive(TEST_WEBHOOK_SECRET)).resolves.toEqual({ ok: true });
    expect(handleUpdate).toHaveBeenCalledTimes(1);
    expect(handleUpdate).toHaveBeenCalledWith({ update_id: 42 });
    expect(status).not.toHaveBeenCalled();
  });
});
