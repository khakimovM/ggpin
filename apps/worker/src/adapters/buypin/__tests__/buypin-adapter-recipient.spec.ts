import { Logger } from '@nestjs/common';
import { BuypinApiKey } from '../../../config/buypin-env';
import { REFUSAL } from '../__fixtures__/orders';
import { BuypinClient } from '../buypin-client';
import { BuypinHttp } from '../buypin-http';
import { BuypinRateLimiter } from '../buypin-rate-limit';
import { BUYPIN_LIST_CHECK_MS, BuypinAdapter } from '../buypin.adapter';
import { PACK, setup, signal } from './buypin-adapter.fixtures';
import { TEST_KEY, json } from './buypin-fakes';

beforeEach(() => void jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

describe('validateRecipient', () => {
  const FOUND = { success: true, data: { username: 'Ali' } };
  const product = (...supplierSkus: string[]) => ({ id: 'p', slug: 'pubg-mobile', supplierSkus });
  const input = { playerId: '512345678' };
  const found = { status: 'FOUND', providerRef: 'pubg-mobile/512345678', displayName: 'Ali' };

  it('two lists of one game: the second is asked when the first cannot tell', async () => {
    const { adapter, seen } = setup(json(REFUSAL, 422), json(FOUND));
    const codes = product(PACK, 'pubg-mobile-r2/60uc', 'pubg-mobile-buykos-v2/325uc');
    const result = await adapter.validateRecipient(codes, input, signal(), 'BEFORE_PAYMENT');
    expect(result).toEqual(found);
    expect(seen.map(({ url }) => url.split('/').at(-2))).toEqual([
      'pubg-mobile-buykos-v2',
      'pubg-mobile-r2',
    ]);
  });

  it('a first list that hangs leaves time for the second while the customer waits', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'] });
    const perList = new AbortController();
    const timeout = jest.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      return ms === BUYPIN_LIST_CHECK_MS ? perList.signal : new AbortController().signal;
    });
    try {
      const asked: string[] = [];
      const http = new BuypinHttp({
        fetch: (url) => {
          asked.push(url.split('/').at(-2) ?? '');
          if (asked.length > 1) return Promise.resolve(json(FOUND));
          setImmediate(() => perList.abort());
          return new Promise(() => undefined);
        },
        key: new BuypinApiKey(TEST_KEY),
      });
      const limiter = new BuypinRateLimiter();
      const client = new BuypinClient(http, limiter);
      const { adapter } = setup();
      const slow = new BuypinAdapter({ ...adapter['deps'], client });
      const codes = product(PACK, 'pubg-mobile-r2/60uc');
      expect(await slow.validateRecipient(codes, input, signal(), 'BEFORE_PAYMENT')).toEqual(found);
      expect(asked).toEqual(['pubg-mobile-buykos-v2', 'pubg-mobile-r2']);
      // Only the list that is followed by another one is hurried.
      expect(timeout.mock.calls.filter(([ms]) => ms === BUYPIN_LIST_CHECK_MS)).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    ['packs of two different games', product(PACK, 'oxide/60')],
    ['no code', { id: 'p', slug: 'x' }],
    ['a foreign code', product('sim/86')],
    ['a game that also needs a zone', product('magic-chess/60')],
  ])('%s: nobody is asked', async (_name, codes) => {
    const { adapter, seen } = setup(json(FOUND));
    expect(await adapter.validateRecipient(codes, input, signal())).toEqual({
      status: 'UNAVAILABLE',
    });
    expect(seen).toEqual([]);
  });

  it('"not recognized" is NOT_FOUND only before the payment; unsaid, it is after it', async () => {
    const { adapter } = setup(json(FOUND), json(REFUSAL, 422));
    const codes = product(PACK);
    expect(await adapter.validateRecipient(codes, input, signal())).toEqual(found);
    const check = (moment?: 'BEFORE_PAYMENT' | 'AFTER_PAYMENT') =>
      adapter.validateRecipient(codes, input, signal(), moment);
    expect(await check('BEFORE_PAYMENT')).toEqual({ status: 'NOT_FOUND' });
    expect(await check('AFTER_PAYMENT')).toEqual({ status: 'UNAVAILABLE' });
    expect(await check()).toEqual({ status: 'UNAVAILABLE' });
  });

  it('a paid order is checked on its own budget, not on the customers’', async () => {
    const { adapter, limiter } = setup(json(FOUND));
    while (limiter.take('LOOKUP'));
    const check = (moment: 'BEFORE_PAYMENT' | 'AFTER_PAYMENT') =>
      adapter.validateRecipient(product(PACK), input, signal(), moment);
    expect(await check('BEFORE_PAYMENT')).toEqual({ status: 'UNAVAILABLE' });
    expect(await check('AFTER_PAYMENT')).toEqual(found);
  });
});
