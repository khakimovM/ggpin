import { beginCell } from '@ton/core';
import { expiredProvenUnsent } from '../../ton/ton-sign-guards';
import {
  TON_PAYLOAD_HASH_KEY,
  duplicatePayload,
  fragmentRefKey,
  fragmentRefKeyOf,
  fragmentReqIdOf,
} from '../../ton/ton-duplicate-payload';
import { payloadHashFor } from '../fulfill-steps';

// S8 round 2 delta (head session's rule): one payload hash belongs to ONE order, and so does one
// Fragment request id (delta CR #2). Another order's attempt (hash or request id) or ORDER transfer
// blocks in any status; expiredProvenUnsent stays the rule for the order's OWN earlier payouts.

const LATE = { ton: { late: { from: 'EXPIRED', outcome: 'SEQNO_HELD', via: 'SCAN' } } };
const LATE_DESTINATION = { ton: { lateDestination: { outcome: 'OTHER_TRANSFER' } } };

describe('expiredProvenUnsent (the order own earlier payouts)', () => {
  it('EXPIRED without a late fact: proven unsent', () => {
    expect(expiredProvenUnsent('EXPIRED', null)).toBe(true);
    expect(expiredProvenUnsent('EXPIRED', { ton: { confirmedAt: 'x' } })).toBe(true);
    expect(expiredProvenUnsent('EXPIRED', { ton: { late: null } })).toBe(true);
  });

  it('EXPIRED with a late fact, or any other status: not proven', () => {
    expect(expiredProvenUnsent('EXPIRED', LATE)).toBe(false);
    expect(expiredProvenUnsent('EXPIRED', LATE_DESTINATION)).toBe(false);
    for (const status of ['SIGNED', 'BROADCAST', 'CONFIRMED', 'BOUNCED', 'ONCHAIN_FAILED']) {
      expect(expiredProvenUnsent(status, null)).toBe(false);
    }
  });
});

function fakeTx(attempt: { id: string } | null, transfer: { id: string } | null) {
  const attemptQuery = jest.fn((_args: unknown) => Promise.resolve(attempt));
  const transferQuery = jest.fn((_args: unknown) => Promise.resolve(transfer));
  const tx = {
    fulfillmentAttempt: { findFirst: attemptQuery },
    tonTransfer: { findFirst: transferQuery },
  };
  return {
    tx: tx as unknown as Parameters<typeof duplicatePayload>[0],
    attemptQuery,
    transferQuery,
  };
}

const BY_HASH = { request: { path: [TON_PAYLOAD_HASH_KEY], equals: 'h' } };

describe('duplicatePayload (other orders, any status)', () => {
  it('without a request id: any other order attempt and ORDER transfer of the hash', async () => {
    const { tx, attemptQuery, transferQuery } = fakeTx(null, null);
    await expect(duplicatePayload(tx, 'order-b', 'h', null, null)).resolves.toBe(false);
    expect(attemptQuery).toHaveBeenCalledWith({
      where: { orderId: { not: 'order-b' }, OR: [BY_HASH] },
      select: { id: true },
    });
    expect(transferQuery).toHaveBeenCalledWith({
      where: { purpose: 'ORDER', payloadHash: 'h', attempt: { orderId: { not: 'order-b' } } },
      select: { id: true },
    });
  });

  it('with a request id: another order attempt with that Fragment request id blocks too', async () => {
    const { tx, attemptQuery } = fakeTx(null, null);
    await duplicatePayload(tx, 'order-b', 'h', 'req-1', null);
    expect(attemptQuery).toHaveBeenCalledWith({
      where: {
        orderId: { not: 'order-b' },
        OR: [BY_HASH, { request: { path: ['fragment', 'reqId'], equals: 'req-1' } }],
      },
      select: { id: true },
    });
  });

  it('with a Ref key (owner 2026-12-08, SA L-2): another order attempt with that Ref blocks too', async () => {
    const { tx, attemptQuery } = fakeTx(null, null);
    await duplicatePayload(tx, 'order-b', 'h', 'req-1', fragmentRefKey('FragRef01'));
    expect(attemptQuery).toHaveBeenCalledWith({
      where: {
        orderId: { not: 'order-b' },
        OR: [
          BY_HASH,
          { request: { path: ['fragment', 'reqId'], equals: 'req-1' } },
          { request: { path: ['fragment', 'refKey'], equals: 'fragref01' } },
        ],
      },
      select: { id: true },
    });
  });

  it('a found attempt or a found transfer blocks', async () => {
    const found = (a: { id: string } | null, t: { id: string } | null) =>
      duplicatePayload(fakeTx(a, t).tx, 'o', 'h', 'r', 'fragref01');
    await expect(found({ id: 'a' }, null)).resolves.toBe(true);
    await expect(found(null, { id: 't' })).resolves.toBe(true);
    await expect(found(null, null)).resolves.toBe(false);
  });
});

describe('fragmentRefKey / fragmentRefKeyOf (SA L-2)', () => {
  it('one key whatever the case of the Ref', () => {
    expect(fragmentRefKey('FragRef01')).toBe('fragref01');
    expect(fragmentRefKey('FRAGREF01')).toBe(fragmentRefKey('fragref01'));
  });

  it('reads request.fragment.refKey, null for anything else', () => {
    expect(fragmentRefKeyOf({ fragment: { reqId: 'r1', refKey: 'fragref01' } })).toBe('fragref01');
    expect(fragmentRefKeyOf({ fragment: { reqId: 'r1', ref: 'FragRef01' } })).toBeNull();
    expect(fragmentRefKeyOf({ fragment: { refKey: '' } })).toBeNull();
    expect(fragmentRefKeyOf({ fragment: { refKey: 7 } })).toBeNull();
    expect(fragmentRefKeyOf(null)).toBeNull();
  });
});

describe('fragmentReqIdOf', () => {
  it('reads request.fragment.reqId, null for anything else', () => {
    expect(fragmentReqIdOf({ fragment: { reqId: 'r1' }, ton: {} })).toBe('r1');
    expect(fragmentReqIdOf({ fragment: { reqId: '' } })).toBeNull();
    expect(fragmentReqIdOf({ fragment: { reqId: 7 } })).toBeNull();
    expect(fragmentReqIdOf({ fragment: [] })).toBeNull();
    expect(fragmentReqIdOf({ simulated: true })).toBeNull();
    expect(fragmentReqIdOf(null)).toBeNull();
    expect(fragmentReqIdOf(undefined)).toBeNull();
  });
});

describe('payloadHashFor (delta CR #4: fail-closed for a TON-paid order)', () => {
  const body = beginCell().storeUint(0, 32).storeStringTail('one link').endCell();
  const ton = (payloadBoc: string) => ({
    ton: { toAddress: '0:00', amountNano: '1', payloadBoc },
  });

  it('TON-paid: the payload cell hash, or undefined when it cannot be read', () => {
    const boc = body.toBoc().toString('base64');
    expect(payloadHashFor('TON', ton(boc))).toBe(body.hash().toString('hex'));
    expect(payloadHashFor('TON', ton('not a boc'))).toBeUndefined();
    expect(payloadHashFor('TON', { simulated: true })).toBeUndefined();
  });

  it('not TON-paid: null, whatever the request', () => {
    expect(payloadHashFor('USDT', ton(body.toBoc().toString('base64')))).toBeNull();
    expect(payloadHashFor('USDT', null)).toBeNull();
  });
});
