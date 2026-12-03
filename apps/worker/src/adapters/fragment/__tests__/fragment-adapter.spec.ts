import { UNVERIFIED_FRAGMENT_PARSER } from '../fragment-answers';
import { FragmentUnavailableError } from '../fragment-api-client';
import { FragmentAdapter } from '../fragment.adapter';
import {
  HOT_WALLET,
  NO_SIGNAL,
  PREMIUM,
  STARS,
  STORED_REF,
  buildAdapter,
  prepareContext,
} from './fragment-adapter.fakes';

// The real Fragment adapter (phase 5 S8, phase 1): health, the recipient check and the parts that
// never move value, on SYNTHETIC parse-layer answers (fragment-adapter.fakes.ts). Fragment's own
// JSON is not involved: the parse layer is built from the owner's fixtures in phase 2.

const USER = { username: 'synthetic_user' };

describe('FragmentAdapter: health (fail-closed)', () => {
  it('the unverified parse layer keeps it DOWN and nothing is asked', async () => {
    const sessionHealth = jest.fn(() => Promise.resolve('OK' as const));
    const client = { call: jest.fn() };
    const adapter = new FragmentAdapter({
      client,
      parser: UNVERIFIED_FRAGMENT_PARSER,
      sessionHealth,
      payAddresses: new Set(),
      linkMinValidityMs: 120_000,
      hotWalletRaw: HOT_WALLET,
    });
    await expect(adapter.health()).resolves.toBe('DOWN');
    await expect(adapter.validateRecipient(STARS, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
    await expect(adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
      FragmentUnavailableError,
    );
    expect(sessionHealth).not.toHaveBeenCalled();
    expect(client.call).not.toHaveBeenCalled();
  });

  it('with a verified parse layer it follows the session health', async () => {
    const built = buildAdapter();
    await expect(built.adapter.health()).resolves.toBe('OK');
    built.sessionHealth = 'DOWN';
    await expect(built.adapter.health()).resolves.toBe('DOWN');
  });

  it('is TON-paid, the FRAGMENT route; send/confirm never deliver, quote/balance are not its', async () => {
    const { adapter } = buildAdapter();
    expect(adapter.code).toBe('FRAGMENT');
    expect(adapter.costCurrency).toBe('TON');
    await expect(adapter.send()).resolves.toMatchObject({ status: 'UNKNOWN' });
    await expect(adapter.confirm()).resolves.toMatchObject({ status: 'UNKNOWN' });
    await expect(adapter.quote()).rejects.toThrow('cost source');
    await expect(adapter.getBalance()).rejects.toThrow('TON module');
  });
});

describe('FragmentAdapter.validateRecipient', () => {
  it('a product it cannot name is UNAVAILABLE, never priced as Stars (D-68 (3))', async () => {
    const { adapter, api } = buildAdapter();
    const other = { id: 'cmprod0000000000000000009', slug: 'stars' };
    await expect(adapter.validateRecipient(other, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
    expect(api.calls).toHaveLength(0);
  });

  it('no username field: UNAVAILABLE; not a username: NOT_FOUND; neither asks Fragment', async () => {
    const { adapter, api } = buildAdapter();
    await expect(adapter.validateRecipient(STARS, {}, NO_SIGNAL)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
    await expect(adapter.validateRecipient(STARS, { username: '1x' }, NO_SIGNAL)).resolves.toEqual({
      status: 'NOT_FOUND',
    });
    expect(api.calls).toHaveLength(0);
  });

  it('Stars: FOUND with the handle and name; one LOOKUP search with an empty quantity', async () => {
    const { adapter, api } = buildAdapter();
    await expect(
      adapter.validateRecipient(STARS, { username: '@Synthetic_User' }, NO_SIGNAL),
    ).resolves.toEqual({ status: 'FOUND', providerRef: STORED_REF, displayName: 'Synthetic Name' });
    expect(api.calls).toHaveLength(1);
    expect(api.calls[0]).toMatchObject({
      method: 'searchStarsRecipient',
      lane: 'LOOKUP',
      page: '/stars/buy',
      fields: { query: 'synthetic_user', quantity: '' },
    });
  });

  it('Premium: asks for 3 months; PREMIUM_EXTENDS is passed on; HAS_PREMIUM is REFUSED', async () => {
    const { adapter, api, parser } = buildAdapter();
    parser.searchAnswer = {
      kind: 'FOUND',
      recipient: STORED_REF,
      displayName: 'Synthetic Name',
      notices: ['PREMIUM_EXTENDS'],
    };
    await expect(adapter.validateRecipient(PREMIUM, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'FOUND',
      providerRef: STORED_REF,
      displayName: 'Synthetic Name',
      notices: ['PREMIUM_EXTENDS'],
    });
    expect(api.calls[0]).toMatchObject({
      method: 'searchPremiumGiftRecipient',
      page: '/premium/gift',
      fields: { query: 'synthetic_user', months: '3' },
    });
    parser.searchAnswer = { kind: 'HAS_PREMIUM' };
    await expect(adapter.validateRecipient(PREMIUM, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'REFUSED',
      reason: 'HAS_PREMIUM',
    });
    parser.searchAnswer = { kind: 'NOT_FOUND' };
    await expect(adapter.validateRecipient(PREMIUM, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'NOT_FOUND',
    });
  });

  it.each([
    ['a Stars answer with a Premium notice', 'STARS', 'notice'],
    ['HAS_PREMIUM for Stars', 'STARS', 'premium'],
    ['an unknown shape', 'PREMIUM', 'shape'],
  ] as const)(
    '%s fails only that check (CR #3 / SA M-3: counted, no latch yet)',
    async (_, product, kind) => {
      const built = buildAdapter();
      built.parser.searchAnswer =
        kind === 'notice'
          ? { kind: 'FOUND', recipient: 'r', displayName: 'N', notices: ['PREMIUM_EXTENDS'] }
          : kind === 'premium'
            ? { kind: 'HAS_PREMIUM' }
            : { kind: 'FAILED', failure: 'SHAPE' };
      const ref = product === 'STARS' ? STARS : PREMIUM;
      await expect(built.adapter.validateRecipient(ref, USER, NO_SIGNAL)).resolves.toEqual({
        status: 'UNAVAILABLE',
      });
      await expect(built.adapter.health()).resolves.toBe('OK');
      expect(built.latches).toEqual([]);
    },
  );

  it.each(['SESSION', 'BUSY', 'STALE_HASH', 'KYC', 'WALLET'] as const)(
    'FAILED %s is UNAVAILABLE without the latch',
    async (failure) => {
      const built = buildAdapter();
      built.parser.searchAnswer = { kind: 'FAILED', failure };
      await expect(built.adapter.validateRecipient(STARS, USER, NO_SIGNAL)).resolves.toEqual({
        status: 'UNAVAILABLE',
      });
      await expect(built.adapter.health()).resolves.toBe('OK');
    },
  );

  it('a name our schema refuses is UNAVAILABLE for that recipient, not a broken adapter', async () => {
    const built = buildAdapter();
    built.parser.searchAnswer = {
      kind: 'FOUND',
      recipient: STORED_REF,
      displayName: 'bad‮name',
      notices: [],
    };
    await expect(built.adapter.validateRecipient(STARS, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it('a client failure (no session, rate limit, timeout) is UNAVAILABLE, never NOT_FOUND', async () => {
    const built = buildAdapter();
    built.api.fail = new FragmentUnavailableError('RATE_LIMITED');
    await expect(built.adapter.validateRecipient(STARS, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
    built.api.fail = new Error('anything else');
    await expect(built.adapter.validateRecipient(STARS, USER, NO_SIGNAL)).resolves.toEqual({
      status: 'UNAVAILABLE',
    });
  });

  it("the caller's abort reaches the client (and a timeout of its own bounds it)", async () => {
    const built = buildAdapter();
    const controller = new AbortController();
    await built.adapter.validateRecipient(STARS, USER, controller.signal);
    const signal = built.api.calls[0]?.signal;
    expect(signal?.aborted).toBe(false);
    controller.abort();
    expect(signal?.aborted).toBe(true);
  });
});
