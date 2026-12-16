import { Logger } from '@nestjs/common';
import type { NotifyJob } from '@repo/shared';
import { BuypinApiKey } from '../../../config/buypin-env';
import { BuypinAlerts } from '../buypin-alerts';
import { BuypinError } from '../buypin-error';
import { BUYPIN_FUNDS_LOOK_EVERY_MS, BuypinHealth, type PurchaseEnd } from '../buypin-health';
import { parseAccount } from '../buypin-parsers';
import { BUYPIN_REFUSAL_MAX_PAUSE_MS, BUYPIN_REFUSAL_PAUSE_MS } from '../buypin-refusals';
import { NOW, TEST_KEY, meAnswer } from './buypin-fakes';

// What the account watch learns from our own purchases (audit M-2, review M-1): whether the balance
// covers one more, and whether BuyPin keeps refusing to sell.

const USD = 1_000_000n;
const CREATED: PurchaseEnd = { kind: 'CREATED' };
const refused = (code: 'AUTH' | 'REFUSED' | 'NOT_FOUND'): PurchaseEnd => ({
  kind: 'REFUSED',
  code,
});

function watch(balance = 100) {
  const account = { balance, down: false, looks: 0 };
  const refs: string[] = [];
  const queue = {
    add: (_name: string, data: NotifyJob) => {
      refs.push('alert' in data ? `${data.alert} ${data.refId.replace(/_\d+$/, '')}` : '');
      return Promise.resolve({});
    },
  };
  const client = {
    account: () => {
      account.looks += 1;
      if (account.down) return Promise.reject(new BuypinError('SERVER'));
      return Promise.resolve(parseAccount(meAnswer({ balance: account.balance })));
    },
  };
  const key = new BuypinApiKey(TEST_KEY);
  const health = new BuypinHealth(client, new BuypinAlerts(queue), {
    BUYPIN: { mode: 'live', key, costSurchargeBps: 0, minBalanceMicroUsdt: 10n * USD },
  });
  return { health, account, refs, settled: () => health.onModuleDestroy() };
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

describe('does the balance cover the purchase', () => {
  it('exactly the cost does, a micro-USDT more does not, without a request', async () => {
    const { health, account } = watch(30);
    await health.look(NOW);
    expect(health.affords(30n * USD)).toBe(true);
    expect(health.affords(30n * USD + 1n)).toBe(false);
    expect(await health.covers(30n * USD, NOW)).toBe(true);
    expect(account.looks).toBe(1);
  });

  it('too little: one fresh look, the owner is told, and no more looks for a while', async () => {
    const { health, account, refs, settled } = watch(30);
    await health.look(NOW);
    expect(await health.covers(50n * USD, NOW)).toBe(false);
    expect(account.looks).toBe(2);
    // The job's own retries.
    for (const after of [5_000, 15_000, 35_000, BUYPIN_FUNDS_LOOK_EVERY_MS - 1]) {
      expect(await health.covers(50n * USD, NOW + after)).toBe(false);
    }
    expect(account.looks).toBe(2);
    await settled();
    expect(refs).toEqual(['supplierLowBalance BUYPIN']);
    // Topped up: the next look lets it through.
    account.balance = 60;
    expect(await health.covers(50n * USD, NOW + BUYPIN_FUNDS_LOOK_EVERY_MS)).toBe(true);
    expect(health.affords(50n * USD)).toBe(true);
  });

  it('no balance was ever read: not covered, but nobody is told it is low', async () => {
    const { health, account, refs, settled } = watch();
    account.down = true;
    expect(await health.covers(1n, NOW)).toBe(false);
    expect(health.affords(1n)).toBe(false);
    await settled();
    expect(refs).toEqual([]);
  });

  it('what we have just spent is not there any more, before any new look', async () => {
    const { health, account } = watch(100);
    await health.look(NOW);
    const ended = health.buying(60n * USD);
    expect(health.affords(50n * USD)).toBe(false);
    ended(CREATED, NOW + 1_000);
    expect(health.affords(50n * USD)).toBe(false);
    // A look that started before the answer may have missed it; a later one has not.
    await health.look(NOW + 500);
    expect(health.affords(50n * USD)).toBe(false);
    account.balance = 55;
    await health.look(NOW + 2_000);
    expect(health.affords(55n * USD)).toBe(true);
  });

  it('a refused purchase costs nothing, an unclear one may have', async () => {
    const { health } = watch(100);
    await health.look(NOW);
    health.buying(60n * USD)(refused('REFUSED'), NOW);
    expect(health.affords(100n * USD)).toBe(true);
    health.buying(60n * USD)({ kind: 'UNKNOWN', code: 'TIMEOUT' }, NOW);
    expect(health.affords(41n * USD)).toBe(false);
    expect(health.affords(40n * USD)).toBe(true);
  });
});

describe('BuyPin keeps refusing to sell', () => {
  const buy = (health: BuypinHealth, end: PurchaseEnd, atMs: number) => {
    health.buying(USD)(end, atMs);
    return health.look(atMs);
  };

  it('a refused key stops everything at once, although the account looks fine', async () => {
    const { health, refs, settled } = watch();
    await health.look(NOW);
    expect(await buy(health, refused('AUTH'), NOW)).toBe('DOWN');
    expect(health.health(NOW + BUYPIN_REFUSAL_PAUSE_MS - 1)).toBe('DOWN');
    await settled();
    expect(refs).toEqual(['supplierAdapterDown BUYPIN_AUTH']);
  });

  it('other refusals: the third in a row does; one that worked starts the count again', async () => {
    const { health, refs, settled } = watch();
    await health.look(NOW);
    for (const end of [refused('REFUSED'), refused('NOT_FOUND'), CREATED, refused('REFUSED')]) {
      expect(await buy(health, end, NOW)).toBe('OK');
    }
    // An unclear answer neither counts nor ends the row.
    expect(await buy(health, { kind: 'UNKNOWN', code: 'SERVER' }, NOW)).toBe('OK');
    expect(await buy(health, refused('REFUSED'), NOW)).toBe('OK');
    await settled();
    expect(refs).toEqual([]);
    expect(await buy(health, refused('REFUSED'), NOW)).toBe('DOWN');
    await settled();
    expect(refs).toEqual(['supplierAdapterDown BUYPIN_PURCHASE']);
  });

  it('after the pause one order tries; one more refusal pauses for longer, up to a limit', async () => {
    const { health } = watch();
    let at = NOW;
    await buy(health, refused('AUTH'), at);
    let expected = BUYPIN_REFUSAL_PAUSE_MS;
    for (let i = 0; i < 6; i += 1) {
      await health.look(at + expected - 1);
      expect(health.health(at + expected - 1)).toBe('DOWN');
      at += expected;
      await health.look(at);
      expect(health.health(at)).toBe('OK');
      expect(await buy(health, refused('REFUSED'), at)).toBe('DOWN');
      expected = Math.min(expected * 2, BUYPIN_REFUSAL_MAX_PAUSE_MS);
    }
    expect(expected).toBe(BUYPIN_REFUSAL_MAX_PAUSE_MS);
    expect(await buy(health, CREATED, at)).toBe('OK');
  });
});
