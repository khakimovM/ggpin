import { AdminAttemptFactsSchema } from '@repo/shared';
import { attemptFacts, hasWitnessConflict, lateFactOf } from '../admin-attempt-facts';

// docs/04 «Urinish facts» (SA-M4, D-78 (9)): the projection names every field it shows; nothing
// of the stored JSON passes through by itself.

const H = (c: string): string => c.repeat(64);
const BOUNCE = {
  txHash: H('a'),
  txLt: '48120033000001',
  returnTxHash: H('b'),
  returnLt: '48120033000009',
  returnedNanoTon: '230000000',
};
const TRANSFER = {
  id: 't1',
  extMsgHash: H('f'),
  toAddress: `0:${H('c')}`,
  amountNanoTon: 235_000_000n,
};

/** A response as the worker leaves it after every TON fact, plus things that must never show. */
const STORED = {
  providerRef: 'never-shown-provider-ref',
  payloadBoc: 'te6ccNEVERSHOWN',
  ton: {
    bounce: { ...BOUNCE, feeNanoTon: '5000', destinationTxHash: H('d') },
    lateBounce: { ...BOUNCE, destinationTxHash: H('e'), orderStatus: 'DELIVERED', detail: 'x' },
    expiry: {
      first: { transferId: 't1', extMsgHash: H('f'), seqno: 41, atMs: 1_763_380_800_000 },
      second: { seqno: 41, atMs: 1_763_380_900_000 },
    },
    witnessConflict: { detail: 'FOUND', witness: 1 },
    late: {
      from: 'EXPIRED',
      via: 'SCAN',
      outcome: 'SEQNO_HELD',
      txHash: H('9'),
      txLt: '48120033000004',
      feeNanoTon: '4700',
    },
    // synthetic: every key at once for the allowlist leak test, not a worker state
    lateDestination: {
      verdict: 'DESTINATION_ABORTED',
      destTxHash: H('8'),
      orderStatus: 'DELIVERED',
    },
    scan: { cursor: 'opaque' },
  },
};

describe('attemptFacts (allowlist projection)', () => {
  it('shows only the allowlisted facts, the transfer row as the payment target', () => {
    const facts = attemptFacts(STORED, TRANSFER, true);
    expect(facts).toEqual({
      ton: {
        toAddress: TRANSFER.toAddress,
        amountNanoTon: '235000000',
        bounce: BOUNCE,
        expiry: { seqno: 41, observedAt: new Date(1_763_380_800_000).toISOString() },
        lateBounce: BOUNCE,
        late: { outcome: 'SEQNO_HELD', txHash: H('9'), txLt: '48120033000004' },
        lateDestination: { verdict: 'DESTINATION_ABORTED', destTxHash: H('8') },
        witnessConflict: true,
      },
    });
    expect(AdminAttemptFactsSchema.parse(facts)).toEqual(facts);
    const text = JSON.stringify(facts);
    for (const never of [
      'never-shown',
      'te6cc',
      'destinationTxHash',
      'orderStatus',
      'opaque',
      '4700',
    ]) {
      expect([never, text.includes(never)]).toEqual([never, false]);
    }
  });

  it('reads nothing from the request: the same response gives the same facts whatever was asked', () => {
    // The function has no request parameter at all; this pins that the payment target is the
    // transfer row, never `request.ton.toAddress`.
    expect(attemptFacts({ ton: {} }, null, true)).toEqual({
      ton: {
        toAddress: null,
        amountNanoTon: null,
        bounce: null,
        expiry: null,
        lateBounce: null,
        late: null,
        lateDestination: null,
        witnessConflict: false,
      },
    });
  });

  it('an attempt with neither a transfer nor TON facts has `ton: null` (a supplier attempt)', () => {
    expect(attemptFacts(null, null, true)).toEqual({ ton: null });
    expect(attemptFacts({ confirm: 'DELIVERED' }, null, true)).toEqual({ ton: null });
    expect(attemptFacts([], null, true)).toEqual({ ton: null });
  });

  it('a malformed fact is null, never a raw value', () => {
    const bad = {
      ton: {
        bounce: { ...BOUNCE, txHash: 'NOT-HEX' },
        lateBounce: { ...BOUNCE, returnLt: 12 },
        expiry: { first: { seqno: -1, atMs: 1 } },
        witnessConflict: null,
        late: { outcome: 'CONFIRMED', txHash: H('9') },
        lateDestination: { verdict: 'MAYBE', destTxHash: null },
      },
    };
    expect(attemptFacts(bad, null, true).ton).toEqual({
      toAddress: null,
      amountNanoTon: null,
      bounce: null,
      expiry: null,
      lateBounce: null,
      late: null,
      lateDestination: null,
      witnessConflict: false,
    });
    expect(
      attemptFacts({ ton: { expiry: { first: { seqno: 1, atMs: 'x' } } } }, null, true).ton?.expiry,
    ).toBeNull();
  });

  it('the first expiry observation shows only for the attempt’s own transfer and message (L-3)', () => {
    const first = STORED.ton.expiry.first;
    const withFirst = (patch: Record<string, unknown>): unknown => ({
      ton: { expiry: { first: { ...first, ...patch } } },
    });
    expect(attemptFacts(withFirst({}), TRANSFER, true).ton?.expiry).toEqual({
      seqno: 41,
      observedAt: new Date(first.atMs).toISOString(),
    });
    // Another transfer, another signed message, no transfer at all, no names: no first at all.
    expect(attemptFacts(withFirst({ transferId: 't2' }), TRANSFER, true).ton?.expiry).toBeNull();
    expect(attemptFacts(withFirst({ extMsgHash: H('9') }), TRANSFER, true).ton?.expiry).toBeNull();
    expect(attemptFacts(withFirst({}), null, true).ton?.expiry).toBeNull();
    const unnamed = { ton: { expiry: { first: { seqno: 41, atMs: first.atMs } } } };
    expect(attemptFacts(unnamed, TRANSFER, true).ton?.expiry).toBeNull();
  });
});

describe('attemptFacts without orders.cost (SUPPORT, SA #1)', () => {
  it('every TON amount is null; hashes, lts and the target address stay', () => {
    const facts = attemptFacts(STORED, TRANSFER, false);
    expect(facts.ton).toMatchObject({
      toAddress: TRANSFER.toAddress,
      amountNanoTon: null,
      bounce: { ...BOUNCE, returnedNanoTon: null },
      lateBounce: { ...BOUNCE, returnedNanoTon: null },
      late: { outcome: 'SEQNO_HELD', txHash: H('9') },
    });
    expect(AdminAttemptFactsSchema.parse(facts)).toEqual(facts);
    for (const amount of ['235000000', '230000000', '5000', '4700']) {
      expect([amount, JSON.stringify(facts).includes(amount)]).toEqual([amount, false]);
    }
  });

  it('a stored bounce without its amount is malformed for every reader: null', () => {
    const stored = { ton: { bounce: { ...BOUNCE, returnedNanoTon: null } } };
    expect(attemptFacts(stored, null, true).ton?.bounce).toBeNull();
    expect(attemptFacts(stored, null, false).ton?.bounce).toBeNull();
  });
});

describe('witness conflict and the late fact of a transfer', () => {
  it('a witness conflict is any recorded value; JSON null is none', () => {
    expect(hasWitnessConflict({ ton: { witnessConflict: { detail: 'SEQNO_MOVED' } } })).toBe(true);
    expect(hasWitnessConflict({ ton: { witnessConflict: null } })).toBe(false);
    expect(hasWitnessConflict({ ton: {} })).toBe(false);
    expect(hasWitnessConflict(null)).toBe(false);
  });

  it('the guard-blocking facts win (TON_LATE_FACT_KEYS): destination, then late, then bounce', () => {
    const late = { from: 'EXPIRED' };
    expect(lateFactOf({ ton: { late } })).toBe('LATE');
    expect(lateFactOf({ ton: { lateBounce: BOUNCE } })).toBe('LATE_BOUNCE');
    // `late` blocks the refund guard and `lateBounce` does not: the panel never says "came back"
    // where the guard refuses.
    expect(lateFactOf({ ton: { late, lateBounce: BOUNCE } })).toBe('LATE');
    expect(lateFactOf({ ton: { lateBounce: BOUNCE, lateDestination: {} } })).toBe(
      'LATE_DESTINATION',
    );
    expect(lateFactOf({ ton: { late, lateBounce: BOUNCE, lateDestination: {} } })).toBe(
      'LATE_DESTINATION',
    );
    expect(lateFactOf({ ton: { late: null, lateBounce: null } })).toBeNull();
    expect(lateFactOf({})).toBeNull();
  });
});
