import { rawAddress, parseTonAddress } from '../../../ton/ton-address';
import { judgePrepared, tonInstructionOf } from '../../../fulfillment/fulfill-steps';
import { Cell } from '@ton/core';
import { FragmentUnavailableError } from '../fragment-api-client';
import {
  LINK_MIN_VALIDITY_MS,
  LINK_VALID_UNTIL,
  PAYEE,
  PAYLOAD_BOC,
  STORED_REF,
  buildAdapter,
  premiumContext,
  prepareContext,
} from './fragment-adapter.fakes';

// The real Fragment adapter's `prepare` (phase 5 S8, phase 1) on SYNTHETIC parse-layer answers:
// every way an order can end before any value moves, and the TON instruction it hands to the core.

const NOW = 1_900_000_000_000;

describe('FragmentAdapter.prepare: refusals before Fragment is asked', () => {
  it.each([
    ['a product it cannot name', prepareContext({ product: { id: 'p', slug: 'stars' } })],
    ['Premium of 1 month', premiumContext(1)],
    ['Premium of 24 months', premiumContext(24)],
    ['Premium without a SKU', premiumContext(3, null)],
    ['zero Stars', prepareContext({ sku: { id: null, quantity: 0 } })],
    ['a fractional quantity', prepareContext({ sku: { id: null, quantity: 1.5 } })],
  ])('%s: REFUSED (HELD), nothing asked', async (_, context) => {
    const { adapter, api } = buildAdapter(NOW);
    await expect(adapter.prepare(context)).resolves.toMatchObject({ status: 'REFUSED' });
    expect(api.calls).toHaveLength(0);
  });

  it.each([
    [
      'no handle',
      prepareContext({ recipient: { fields: { username: 'u_name' }, providerRef: null } }),
    ],
    [
      'a blank handle',
      prepareContext({ recipient: { fields: { username: 'u_name' }, providerRef: ' ' } }),
    ],
    ['no username', prepareContext({ recipient: { fields: {}, providerRef: STORED_REF } })],
  ])('%s: RECIPIENT_GONE, never paid unchecked', async (_, context) => {
    const { adapter, api } = buildAdapter(NOW);
    await expect(adapter.prepare(context)).resolves.toEqual({ status: 'RECIPIENT_GONE' });
    expect(api.calls).toHaveLength(0);
  });
});

describe('FragmentAdapter.prepare: READY', () => {
  it('Stars: search, init, link on the PAYMENT lane; the TON instruction the core accepts', async () => {
    const { adapter, api } = buildAdapter(NOW);
    const result = await adapter.prepare(prepareContext());
    if (result.status !== 'READY') throw new Error(`expected READY, got ${result.status}`);
    expect(api.methods()).toEqual([
      'searchStarsRecipient',
      'initBuyStarsRequest',
      'getBuyStarsLink',
    ]);
    expect(api.calls.every((c) => c.lane === 'PAYMENT' && c.page === '/stars/buy')).toBe(true);
    expect(api.calls[0]?.fields).toEqual({ query: 'synthetic_user', quantity: '50' });
    expect(api.calls[1]?.fields).toEqual({
      recipient: STORED_REF,
      quantity: '50',
      payment_method: 'ton',
    });
    expect(api.calls[2]?.fields).toEqual({
      id: 'req_synthetic_1',
      transaction: '1',
      show_sender: '0',
    });
    const { prepared } = result;
    expect(prepared).toMatchObject({
      adapter: 'FRAGMENT',
      costCurrency: 'TON',
      costMinor: 250_000_000n,
      externalRef: null,
    });
    const payloadHash = Cell.fromBase64(PAYLOAD_BOC).hash().toString('hex');
    expect(prepared.request).toEqual({
      fragment: { product: 'STARS', reqId: 'req_synthetic_1', quantity: 50, payloadHash },
      ton: {
        toAddress: PAYEE,
        amountNano: '250000000',
        payloadBoc: PAYLOAD_BOC,
        linkValidUntilSec: LINK_VALID_UNTIL,
      },
    });
    expect(tonInstructionOf(prepared.request)).not.toBeNull();
    const order = {
      costCurrency: 'TON' as const,
      costMinor: 240_000_000n,
      maxCostMinor: 260_000_000n,
    };
    const limits = { supplierMaxPerOrderMicroUsdt: 0n, payAddresses: new Set([PAYEE]) };
    expect(judgePrepared(order, prepared, limits)).toEqual({ kind: 'SEND' });
  });

  it('Premium: months in the search, the init and the attempt request (D-68 (9))', async () => {
    const { adapter, api } = buildAdapter(NOW);
    const result = await adapter.prepare(premiumContext(6));
    if (result.status !== 'READY') throw new Error(`expected READY, got ${result.status}`);
    expect(api.methods()).toEqual([
      'searchPremiumGiftRecipient',
      'initGiftPremiumRequest',
      'getGiftPremiumLink',
    ]);
    expect(api.calls[0]?.fields).toEqual({ query: 'synthetic_user', months: '6' });
    expect(api.calls[1]?.fields).toEqual({ recipient: STORED_REF, months: '6' });
    expect(result.prepared.request).toMatchObject({ fragment: { product: 'PREMIUM', months: 6 } });
  });

  it('a user-friendly payee is stored raw; an init price equal to the link amount is fine', async () => {
    const built = buildAdapter(NOW);
    const friendly = parseTonAddress(PAYEE, 'payee').toString({ bounceable: true });
    built.parser.linkAnswer = {
      kind: 'OK',
      validUntilSec: Math.floor((NOW + 10 * 60_000) / 1000),
      messages: [{ address: friendly, amountNano: 7n, payloadBoc: PAYLOAD_BOC }],
    };
    built.parser.initAnswer = { kind: 'OK', reqId: 'r1', amountNano: 7n };
    const result = await built.adapter.prepare(prepareContext());
    if (result.status !== 'READY') throw new Error(`expected READY, got ${result.status}`);
    expect(tonInstructionOf(result.prepared.request)?.toAddress).toBe(
      rawAddress(parseTonAddress(PAYEE, 'p')),
    );
  });
});

describe('FragmentAdapter.prepare: the recipient again', () => {
  it('NOT_FOUND: RECIPIENT_GONE; another recipient: RECIPIENT_CHANGED; no init either way', async () => {
    const built = buildAdapter(NOW);
    built.parser.searchAnswer = { kind: 'NOT_FOUND' };
    await expect(built.adapter.prepare(prepareContext())).resolves.toEqual({
      status: 'RECIPIENT_GONE',
    });
    built.parser.searchAnswer = {
      kind: 'FOUND',
      recipient: 'someone-else',
      displayName: 'N',
      notices: [],
    };
    await expect(built.adapter.prepare(prepareContext())).resolves.toEqual({
      status: 'RECIPIENT_CHANGED',
    });
    expect(built.api.methods()).toEqual(['searchStarsRecipient', 'searchStarsRecipient']);
  });

  it('Premium appeared after the quote: RECIPIENT_REFUSED (FAILED + REFUND, D-68 (2))', async () => {
    const built = buildAdapter(NOW);
    built.parser.searchAnswer = { kind: 'HAS_PREMIUM' };
    await expect(built.adapter.prepare(premiumContext(3))).resolves.toEqual({
      status: 'RECIPIENT_REFUSED',
    });
  });
});

describe('FragmentAdapter.prepare: holds, retries and the shape latch', () => {
  it.each([
    ['KYC', 'search'],
    ['WALLET', 'init'],
    ['KYC', 'link'],
  ] as const)('%s at %s: REFUSED with its code (HELD + alert)', async (failure, step) => {
    const built = buildAdapter(NOW);
    const answer = { kind: 'FAILED', failure } as const;
    if (step === 'search') built.parser.searchAnswer = answer;
    if (step === 'init') built.parser.initAnswer = answer;
    if (step === 'link') built.parser.linkAnswer = answer;
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'REFUSED',
      code: failure,
    });
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it.each(['SESSION', 'BUSY', 'STALE_HASH'] as const)(
    '%s: throws (nothing sent; the job retries, the last retry holds)',
    async (failure) => {
      const built = buildAdapter(NOW);
      built.parser.initAnswer = { kind: 'FAILED', failure };
      await expect(built.adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
        FragmentUnavailableError,
      );
      await expect(built.adapter.health()).resolves.toBe('OK');
    },
  );

  it('a client failure is a throw, never a result', async () => {
    const built = buildAdapter(NOW);
    built.api.fail = new FragmentUnavailableError('NEVER_CHECKED');
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('NEVER_CHECKED');
  });

  it('the payee is not in FRAGMENT_PAY_ADDRESSES: REFUSED (D-56 (5))', async () => {
    const built = buildAdapter(NOW);
    const other = `0:${'b'.repeat(64)}`;
    built.parser.linkAnswer = {
      kind: 'OK',
      validUntilSec: LINK_VALID_UNTIL,
      messages: [{ address: other, amountNano: 5n, payloadBoc: PAYLOAD_BOC }],
    };
    await expect(built.adapter.prepare(prepareContext())).resolves.toEqual({
      status: 'REFUSED',
      reason: 'the payee is not in FRAGMENT_PAY_ADDRESSES',
      code: 'PAYEE',
    });
  });

  it('the link amount differs from the init price: REFUSED', async () => {
    const built = buildAdapter(NOW);
    built.parser.initAnswer = { kind: 'OK', reqId: 'r1', amountNano: 249_999_999n };
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'REFUSED',
      reason: 'the link amount differs from the init price',
      code: 'AMOUNT_MISMATCH',
    });
  });

  it('a link that ends too soon is not paid (throw, nothing sent)', async () => {
    const built = buildAdapter(NOW);
    const endsSoon = Math.floor((NOW + LINK_MIN_VALIDITY_MS - 1_000) / 1000);
    built.parser.linkAnswer = {
      kind: 'OK',
      validUntilSec: endsSoon,
      messages: [{ address: PAYEE, amountNano: 250_000_000n, payloadBoc: PAYLOAD_BOC }],
    };
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('LINK_EXPIRED');
  });

  const message = { address: PAYEE, amountNano: 5n, payloadBoc: PAYLOAD_BOC };
  it.each([
    ['no message', { messages: [] }],
    ['two messages', { messages: [message, message] }],
    ['a zero amount', { messages: [{ ...message, amountNano: 0n }] }],
    ['a payee that is no address', { messages: [{ ...message, address: 'nope' }] }],
    ['a masterchain payee', { messages: [{ ...message, address: `-1:${'c'.repeat(64)}` }] }],
    ['a payload that is no BOC', { messages: [{ ...message, payloadBoc: 'bm90IGEgYm9j' }] }],
  ])('%s: the shape latch (DOWN, throw)', async (_, link) => {
    const built = buildAdapter(NOW);
    built.parser.linkAnswer = { kind: 'OK', validUntilSec: LINK_VALID_UNTIL, ...link };
    await expect(built.adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
      FragmentUnavailableError,
    );
    await expect(built.adapter.health()).resolves.toBe('DOWN');
    expect(built.latches).toEqual(['SHAPE']);
    // Latched: the next order asks nobody.
    const calls = built.api.calls.length;
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
    expect(built.api.calls).toHaveLength(calls);
  });

  it.each([
    ['a request id that is no token', 'init'],
    ['an unknown search shape', 'search'],
    ['HAS_PREMIUM for Stars', 'premium'],
  ] as const)('%s: the shape latch', async (_, what) => {
    const built = buildAdapter(NOW);
    if (what === 'init') built.parser.initAnswer = { kind: 'OK', reqId: 'a b', amountNano: null };
    if (what === 'search') built.parser.searchAnswer = { kind: 'FAILED', failure: 'SHAPE' };
    if (what === 'premium') built.parser.searchAnswer = { kind: 'HAS_PREMIUM' };
    await expect(built.adapter.prepare(prepareContext())).rejects.toBeInstanceOf(
      FragmentUnavailableError,
    );
    await expect(built.adapter.health()).resolves.toBe('DOWN');
  });
});
