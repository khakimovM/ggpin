import { Logger } from '@nestjs/common';
import type { NotifyJob } from '@repo/shared';
import { BuypinApiKey } from '../../../config/buypin-env';
import { BuypinAlerts } from '../buypin-alerts';
import { BuypinError } from '../buypin-error';
import { BUYPIN_LOOK_MAX_AGE_MS, BuypinHealth, type PurchaseEnd } from '../buypin-health';
import { parseAccount } from '../buypin-parsers';
import { NOW, TEST_KEY, meAnswer } from './buypin-fakes';

// BuypinHealth.status(): the reason CODE beside DOWN that adapter-health publishes for the admin
// panel. Never the balance: only which rule failed.

const USD = 1_000_000n;

function watch(answer: () => unknown) {
  const queue = { add: (_name: string, _data: NotifyJob) => Promise.resolve({}) };
  const client = { account: async () => parseAccount(await answer()) };
  const key = new BuypinApiKey(TEST_KEY);
  return new BuypinHealth(client, new BuypinAlerts(queue), {
    BUYPIN: { mode: 'live', key, costSurchargeBps: 0, minBalanceMicroUsdt: 10n * USD },
  });
}

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
  for (const level of ['log', 'warn', 'error'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('BuypinHealth.status', () => {
  it('off (no client): DOWN OFF', () => {
    const health = new BuypinHealth(null, new BuypinAlerts({ add: () => Promise.resolve({}) }), {
      BUYPIN: undefined,
    });
    expect(health.status(NOW)).toEqual({ health: 'DOWN', reason: 'OFF' });
  });

  it('before the first answer: DOWN NO_ANSWER; a good one: OK; an old one: UNREACHABLE', async () => {
    const health = watch(() => meAnswer());
    expect(health.status(NOW)).toEqual({ health: 'DOWN', reason: 'NO_ANSWER' });
    await health.look(NOW);
    expect(health.status(NOW)).toEqual({ health: 'OK', reason: null });
    expect(health.status(NOW + BUYPIN_LOOK_MAX_AGE_MS + 1)).toEqual({
      health: 'DOWN',
      reason: 'UNREACHABLE',
    });
  });

  it.each<readonly [string, () => unknown, string]>([
    ['no reseller plan', () => meAnswer({ shop: { has_active_tariff: false } }), 'RESELLER'],
    ['no validation plan', () => meAnswer({ shop: { validation_tariff: null } }), 'VALIDATION'],
    ['a balance under the minimum', () => meAnswer({ balance: 9.99 }), 'LOW_BALANCE'],
    [
      'a refused key',
      () => {
        throw new BuypinError('AUTH');
      },
      'AUTH',
    ],
    ['an unknown shape', () => ({ success: true }), 'SHAPE'],
  ])('%s: DOWN %s', async (_name, answer, reason) => {
    const health = watch(answer);
    await health.look(NOW);
    expect(health.status(NOW)).toEqual({ health: 'DOWN', reason });
  });

  it('a good answer after a bad one clears the reason', async () => {
    let balance = 1;
    const health = watch(() => meAnswer({ balance }));
    await health.look(NOW);
    expect(health.status(NOW).reason).toBe('LOW_BALANCE');
    balance = 50;
    await health.look(NOW + 1);
    expect(health.status(NOW + 1)).toEqual({ health: 'OK', reason: null });
  });

  it('purchases refused for three customers: DOWN PAUSED, though the account looks fine', async () => {
    const health = watch(() => meAnswer());
    await health.look(NOW);
    const refused: PurchaseEnd = { kind: 'REFUSED', code: 'REFUSED' };
    for (const user of ['u1', 'u2', 'u3']) health.buying(1n * USD, user)(refused, NOW);
    expect(health.status(NOW)).toEqual({ health: 'DOWN', reason: 'PAUSED' });
    await health.onModuleDestroy();
  });

  it('settled() waits for the look under way and asks nothing itself', async () => {
    let looks = 0;
    const health = watch(() => {
      looks += 1;
      return meAnswer();
    });
    await health.settled();
    expect(looks).toBe(0);
    const look = health.look(NOW);
    await health.settled();
    expect(looks).toBe(1);
    expect(await look).toBe('OK');
  });
});
