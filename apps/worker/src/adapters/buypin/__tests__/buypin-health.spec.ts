import { Logger } from '@nestjs/common';
import { notifyJobId, type NotifyJob } from '@repo/shared';
import { BuypinApiKey } from '../../../config/buypin-env';
import { BuypinAlerts } from '../buypin-alerts';
import {
  BUYPIN_ALERT_REPEAT_MS,
  BUYPIN_LOOK_EVERY_MS,
  BUYPIN_LOOK_MAX_AGE_MS,
  BuypinHealth,
} from '../buypin-health';
import { buildBuypin } from '../buypin.module';
import { NOW, TEST_KEY, clientOver, fakeBuypin, json, meAnswer, type Reply } from './buypin-fakes';

const DAY_MS = 86_400_000;
const hour = (ms: number): string => String(Math.floor(ms / 3_600_000));
const day = (ms: number): string => String(Math.floor(ms / DAY_MS));

function watch(...replies: readonly Reply[]) {
  const jobs: { data: NotifyJob; jobId: string | undefined }[] = [];
  const queue = {
    add: (_name: string, data: NotifyJob, options?: { jobId?: string }) => {
      jobs.push({ data, jobId: options?.jobId });
      return Promise.resolve({});
    },
  };
  let now = NOW;
  const key = new BuypinApiKey(TEST_KEY);
  const health = new BuypinHealth(
    clientOver(fakeBuypin(...replies).fetch, () => now),
    new BuypinAlerts(queue),
    { BUYPIN: { mode: 'live', key, costSurchargeBps: 0, minBalanceMicroUsdt: 20_000_000n } },
  );
  return {
    health,
    jobs,
    look: (afterMs = 0) => {
      now += afterMs;
      return health.look(now);
    },
    refs: () => jobs.map(({ data }) => ('alert' in data ? `${data.alert} ${data.refId}` : '')),
  };
}

let logged: string[] = [];

beforeEach(() => {
  logged = [];
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  const note = (message: unknown): void => void logged.push(String(message));
  jest.spyOn(Logger.prototype, 'log').mockImplementation(note);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(note);
  jest.spyOn(Logger.prototype, 'error').mockImplementation(note);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('BuypinHealth: fail closed', () => {
  it('DOWN before the first look, OK after a good one, DOWN again when it is old', async () => {
    const w = watch(json(meAnswer()));
    expect(w.health.health(NOW)).toBe('DOWN');
    expect(await w.look()).toBe('OK');
    expect(w.health.health(NOW + BUYPIN_LOOK_MAX_AGE_MS)).toBe('OK');
    expect(w.health.health(NOW + BUYPIN_LOOK_MAX_AGE_MS + 1)).toBe('DOWN');
    expect(w.health.health(NOW - 1)).toBe('DOWN');
    expect(w.jobs).toEqual([]);
  });

  const ended = { expires_at: '2026-12-15T12:00:00+00:00' };
  const shop = (patch: object): Response => json(meAnswer({ shop: patch }));
  it.each<readonly [string, Reply, string]>([
    ['no reseller plan', shop({ has_active_tariff: false }), 'RESELLER'],
    ['an ended plan whose flag is still on', shop({ tariff: ended }), 'RESELLER'],
    ['no validation plan', shop({ validation_tariff: null }), 'VALIDATION'],
    ['an ended validation plan', shop({ validation_tariff: ended }), 'VALIDATION'],
    ['401', json({}, 401), 'AUTH'],
    ['403', json({ success: false }, 403), 'AUTH'],
    ['an unknown shape', json({ success: true }), 'SHAPE'],
    ['a redirect', new Response(null, { status: 302 }), 'SHAPE'],
  ])('%s is DOWN at once, even after a good look', async (_name, reply, cause) => {
    const w = watch(json(meAnswer()), reply);
    expect(await w.look()).toBe('OK');
    expect(await w.look(BUYPIN_LOOK_EVERY_MS)).toBe('DOWN');
    expect(w.refs()).toEqual([`supplierAdapterDown BUYPIN_${cause}_${hour(NOW)}`]);
    expect(w.jobs.map(({ jobId }) => jobId)).toEqual(w.jobs.map(({ data }) => notifyJobId(data)));
  });

  it('the balance: exactly the minimum passes, a micro-USDT less is DOWN and told', async () => {
    expect(await watch(json(meAnswer({ balance: 20 }))).look()).toBe('OK');
    const w = watch(json(meAnswer({ balance: 19.999999 })));
    expect(await w.look()).toBe('DOWN');
    expect(w.refs()).toEqual([`supplierLowBalance BUYPIN_${hour(NOW)}`]);
  });

  it('a plan that ends within 3 days still works and is announced once a day', async () => {
    const soon = { expires_at: '2026-12-18T12:00:00+00:00' };
    const w = watch(shop({ tariff: soon }));
    expect(await w.look()).toBe('OK');
    // Still the same UTC day, past the repeat time of the other alerts.
    expect(await w.look(BUYPIN_ALERT_REPEAT_MS + 1)).toBe('OK');
    expect(await w.look(DAY_MS)).toBe('OK');
    expect(w.refs()).toEqual([
      `supplierTariffExpiring BUYPIN_RESELLER_${day(NOW)}`,
      `supplierTariffExpiring BUYPIN_RESELLER_${day(NOW + DAY_MS)}`,
    ]);
    const quiet = watch(shop({ tariff: { expires_at: '2026-12-18T12:00:01+00:00' } }));
    await quiet.look();
    expect(quiet.jobs).toEqual([]);
  });

  it('a short outage keeps the last good look; a long one is DOWN and told', async () => {
    const w = watch(json(meAnswer()), json({}, 503));
    await w.look();
    expect(await w.look(BUYPIN_LOOK_EVERY_MS)).toBe('OK');
    expect(await w.look(2 * BUYPIN_LOOK_EVERY_MS)).toBe('OK');
    expect(w.jobs).toEqual([]);
    expect(await w.look(BUYPIN_LOOK_EVERY_MS)).toBe('DOWN');
    expect(w.refs()).toEqual([`supplierAdapterDown BUYPIN_UNREACHABLE_${hour(NOW)}`]);
  });

  it('a lasting problem is told again after the repeat time, not at every look', async () => {
    const w = watch(json({}, 401));
    await w.look();
    await w.look(BUYPIN_LOOK_EVERY_MS);
    await w.look(BUYPIN_ALERT_REPEAT_MS - BUYPIN_LOOK_EVERY_MS - 1);
    expect(w.jobs).toHaveLength(1);
    await w.look(1);
    expect(w.jobs).toHaveLength(2);
  });
});

describe('repeats', () => {
  it('a cause that went away and came back within the repeat time is not told twice', async () => {
    const [good, bad] = [json(meAnswer()), json({}, 401)];
    const w = watch(bad, good, bad, good, bad);
    await w.look();
    expect(await w.look(BUYPIN_LOOK_EVERY_MS)).toBe('OK');
    expect(await w.look(BUYPIN_LOOK_EVERY_MS)).toBe('DOWN');
    expect(w.jobs).toHaveLength(1);
    await w.look(BUYPIN_LOOK_EVERY_MS);
    await w.look(BUYPIN_ALERT_REPEAT_MS);
    expect(w.jobs).toHaveLength(2);
  });

  it('a 403 page that is not BuyPin’s own keeps the last good look, like an outage', async () => {
    const w = watch(json(meAnswer()), json('<html>', 403));
    await w.look();
    expect(await w.look(BUYPIN_LOOK_EVERY_MS)).toBe('OK');
    expect(w.jobs).toEqual([]);
  });
});

describe('the log and the process', () => {
  it('logs neither the key nor the balance nor the account', async () => {
    const refused = json({ message: TEST_KEY }, 401);
    const w = watch(json(meAnswer({ balance: 7.654321 })), refused, new Error(TEST_KEY));
    await w.look();
    await w.look(BUYPIN_LOOK_EVERY_MS);
    await w.look(BUYPIN_LOOK_EVERY_MS);
    const text = logged.join('\n');
    expect(text).toContain('buypin account look failed: AUTH');
    expect(text).toContain('buypin account look failed: NETWORK');
    for (const secret of [TEST_KEY, '7.654321', '7654321', 'John', 'example.com']) {
      expect(text).not.toContain(secret);
    }
  });

  it('an alert that cannot be queued (no Redis) is given up after 5 s', async () => {
    const alerts = new BuypinAlerts({ add: () => new Promise(() => undefined) });
    const raised = alerts.raise('supplierAdapterDown', `BUYPIN_AUTH_${hour(NOW)}`);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(await raised).toBe(false);
    expect(logged.join()).toContain('supplierAdapterDown not queued: ');
  });

  it('off: no client, no timer, no request, DOWN', async () => {
    const { fetch, seen } = fakeBuypin(json(meAnswer()));
    const client =
      buildBuypin({ BUYPIN: undefined, FULFILLMENT_DRY_RUN: true }, fetch)?.client ?? null;
    expect(client).toBeNull();
    const queue = { add: jest.fn() };
    const health = new BuypinHealth(client, new BuypinAlerts(queue), { BUYPIN: undefined });
    health.onApplicationBootstrap();
    expect(jest.getTimerCount()).toBe(0);
    expect(await health.look(NOW)).toBe('DOWN');
    expect(health.health(NOW)).toBe('DOWN');
    await health.onModuleDestroy();
    expect(seen).toEqual([]);
    expect(queue.add).not.toHaveBeenCalled();
  });
});
