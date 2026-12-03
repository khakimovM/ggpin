import { FragmentUnavailableError } from '../fragment-api-client';
import {
  HOT_WALLET,
  REQ_ID,
  LINK_MIN_VALIDITY_MS,
  LINK_VALID_UNTIL,
  PAYEE,
  PAYLOAD_BOC,
  buildAdapter,
  prepareContext,
} from './fragment-adapter.fakes';

// The link step of the real Fragment adapter's `prepare` (fragment-payout-link.ts), split from
// fragment-payout.spec.ts: the payee allowlist, the amount, the link's deadline and the message
// shapes that latch, on SYNTHETIC parse-layer answers.

const NOW = 1_900_000_000_000;

describe('FragmentAdapter.prepare: the payment link', () => {
  it('the payee is not in FRAGMENT_PAY_ADDRESSES: REFUSED (D-56 (5))', async () => {
    const built = buildAdapter(NOW);
    const other = `0:${'b'.repeat(64)}`;
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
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
    built.parser.initAnswer = { kind: 'OK', reqId: REQ_ID, amountNano: 249_999_999n };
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
      from: HOT_WALLET,
      confirmId: REQ_ID,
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
    built.parser.linkAnswer = {
      kind: 'OK',
      from: HOT_WALLET,
      confirmId: REQ_ID,
      validUntilSec: LINK_VALID_UNTIL,
      ...link,
    };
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
});
