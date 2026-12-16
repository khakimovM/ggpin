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
    const ended = health.buying(60n * USD, 'ali');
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
    health.buying(60n * USD, 'ali')(refused('REFUSED'), NOW);
    expect(health.affords(100n * USD)).toBe(true);
    health.buying(60n * USD, 'ali')({ kind: 'UNKNOWN', code: 'TIMEOUT' }, NOW);
    expect(health.affords(41n * USD)).toBe(false);
    expect(health.affords(40n * USD)).toBe(true);
  });
});

describe('BuyPin keeps not selling', () => {
  const HTML_403: PurchaseEnd = { kind: 'UNKNOWN', code: 'SHAPE' };
  const NO_ANSWER: PurchaseEnd = { kind: 'UNKNOWN', code: 'TIMEOUT' };

  /** The order of this customer ended so; the account itself always looks fine. */
  const buy = (health: BuypinHealth, userId: string, end: PurchaseEnd, atMs = NOW) => {
    health.buying(USD, userId)(end, atMs);
    return health.look(atMs);
  };

  it('a refused key stops everything at once, whoever bought', async () => {
    const { health, refs, settled } = watch();
    await health.look(NOW);
    expect(await buy(health, 'ali', refused('AUTH'))).toBe('DOWN');
    expect(health.health(NOW + BUYPIN_REFUSAL_PAUSE_MS - 1)).toBe('DOWN');
    await settled();
    expect(refs).toEqual(['supplierAdapterDown BUYPIN_AUTH']);
  });

  it.each([
    ['refusals', refused('REFUSED')],
    ['packs not found', refused('NOT_FOUND')],
    ['an HTML 403 while the account answers (D-1)', HTML_403],
    ['timeouts', NO_ANSWER],
  ])('%s: the third customer in a row stops it, and the owner hears once', async (_name, end) => {
    const { health, refs, settled } = watch();
    expect(await buy(health, 'ali', end)).toBe('OK');
    expect(await buy(health, 'vali', end)).toBe('OK');
    await settled();
    expect(refs).toEqual([]);
    expect(await buy(health, 'guli', end)).toBe('DOWN');
    expect(health.health(NOW + BUYPIN_REFUSAL_PAUSE_MS - 1)).toBe('DOWN');
    await settled();
    expect(refs).toEqual(['supplierAdapterDown BUYPIN_PURCHASE']);
  });

  it('refusals and unclear answers are one row; only an order BuyPin named ends it', async () => {
    const { health } = watch();
    await buy(health, 'ali', refused('REFUSED'));
    await buy(health, 'vali', HTML_403);
    expect(await buy(health, 'guli', CREATED)).toBe('OK');
    expect(await buy(health, 'guli', NO_ANSWER)).toBe('OK');
    expect(await buy(health, 'ali', refused('REFUSED'))).toBe('OK');
    // Many good looks at the account in between prove nothing.
    for (let i = 0; i < 5; i += 1) await health.look(NOW);
    expect(await buy(health, 'vali', HTML_403)).toBe('DOWN');
  });

  it.each([
    ['refused', refused('REFUSED')],
    ['unanswered', NO_ANSWER],
  ])('one customer, %s again and again, stops nobody (D-2)', async (_name, end) => {
    const { health, refs, settled } = watch();
    for (let i = 0; i < 20; i += 1) expect(await buy(health, 'ali', end)).toBe('OK');
    expect(await buy(health, 'vali', end)).toBe('OK');
    await settled();
    expect(refs).toEqual([]);
  });

  it('after a pause one customer cannot prolong it; two can, longer each time, up to a limit', async () => {
    const { health } = watch();
    for (const userId of ['ali', 'vali', 'guli']) await buy(health, userId, refused('REFUSED'));
    let at = NOW;
    let expected = BUYPIN_REFUSAL_PAUSE_MS;
    for (let i = 0; i < 6; i += 1) {
      expect(await health.look(at + expected - 1)).toBe('DOWN');
      at += expected;
      expect(await health.look(at)).toBe('OK');
      for (let j = 0; j < 5; j += 1) {
        expect(await buy(health, 'ali', refused('REFUSED'), at)).toBe('OK');
      }
      expect(await buy(health, 'vali', HTML_403, at)).toBe('DOWN');
      expected = Math.min(expected * 2, BUYPIN_REFUSAL_MAX_PAUSE_MS);
    }
    expect(expected).toBe(BUYPIN_REFUSAL_MAX_PAUSE_MS);
    // A success forgets the pauses too: three customers again, and the short pause.
    at += expected;
    expect(await buy(health, 'ali', CREATED, at)).toBe('OK');
    await buy(health, 'ali', HTML_403, at);
    expect(await buy(health, 'vali', HTML_403, at)).toBe('OK');
    expect(await buy(health, 'guli', HTML_403, at)).toBe('DOWN');
    expect(await health.look(at + BUYPIN_REFUSAL_PAUSE_MS)).toBe('OK');
  });

  it('a customer is in no log line and in no alert', async () => {
    const lines: unknown[] = [];
    for (const level of ['log', 'warn', 'error'] as const) {
      jest.spyOn(Logger.prototype, level).mockImplementation((...line: unknown[]) => {
        lines.push(line);
      });
    }
    const { health, refs, settled } = watch();
    for (const userId of ['cm9ali', 'cm9vali', 'cm9guli']) await buy(health, userId, HTML_403);
    await buy(health, 'cm9ali', refused('AUTH'));
    await settled();
    expect(refs).toHaveLength(2);
    expect(JSON.stringify([lines, refs])).not.toContain('cm9');
  });
});
