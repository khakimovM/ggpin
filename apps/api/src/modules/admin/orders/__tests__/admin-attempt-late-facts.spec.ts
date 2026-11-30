import { AdminAttemptFactsSchema } from '@repo/shared';
import { attemptFacts } from '../admin-attempt-facts';

// `facts.ton.late` and `facts.ton.lateDestination` (fulfillment #2): the late scan's find and the
// destination's verdict, in the shapes apps/worker writes them (ton-late-writes.ts confirmLate,
// notSentMark, LATE_DESTINATION; ton-late-other.ts markOtherTransfer), projected field by field.

const H = (c: string): string => c.repeat(64);
const TX = { txHash: H('a'), txLt: '48120033000001' };
/** `txFacts(tx)` of the worker: our transaction and its fee. */
const TX_FACTS = { ...TX, feeNanoTon: '4700' };

const lateOf = (late: unknown, amounts = true) =>
  attemptFacts({ ton: { late } }, null, amounts).ton?.late;
const destinationOf = (lateDestination: unknown) =>
  attemptFacts({ ton: { lateDestination } }, null, true).ton?.lateDestination;

describe('facts.ton.late', () => {
  it('CONFIRMED (scan or hint): the outcome and our transaction, never the fee or the hint', () => {
    expect(lateOf({ from: 'EXPIRED', outcome: 'CONFIRMED', via: 'SCAN', ...TX_FACTS })).toEqual({
      outcome: 'CONFIRMED',
      ...TX,
    });
    const hinted = {
      from: 'CONSUMED_UNMATCHED',
      outcome: 'CONFIRMED',
      via: 'HINT',
      auditId: 'cm00000000000000000audit1',
      ...TX_FACTS,
    };
    expect(lateOf(hinted)).toEqual({ outcome: 'CONFIRMED', ...TX });
    expect(JSON.stringify(lateOf(hinted))).not.toContain('audit1');
  });

  it('SUSPECT (with its detail) and SEQNO_HELD keep the transfer "not sent"; both are shown', () => {
    const suspect = {
      from: 'EXPIRED',
      outcome: 'SUSPECT',
      via: 'SCAN',
      detail: 'NO_OUT_MSG',
      ...TX_FACTS,
    };
    expect(lateOf(suspect)).toEqual({ outcome: 'SUSPECT', ...TX });
    const held = { from: 'CONSUMED_UNMATCHED', outcome: 'SEQNO_HELD', via: 'SCAN', ...TX_FACTS };
    expect(lateOf(held)).toEqual({ outcome: 'SEQNO_HELD', ...TX });
  });

  it('OTHER_TRANSFER (ton-late-other.ts): the hinted transaction carries this message', () => {
    const other = {
      from: 'EXPIRED',
      outcome: 'OTHER_TRANSFER',
      via: 'HINT',
      auditId: 'cm00000000000000000audit2',
      hintedTransferId: 'cm0000000000000transfer9',
      ...TX,
    };
    const shown = lateOf(other);
    expect(shown).toEqual({ outcome: 'OTHER_TRANSFER', ...TX });
    expect(AdminAttemptFactsSchema.parse({ ton: { ...emptyTon(), late: shown } })).toBeTruthy();
  });

  it('no amount in it, so it is the same for a reader without orders.cost', () => {
    const late = { from: 'EXPIRED', outcome: 'CONFIRMED', via: 'SCAN', ...TX_FACTS };
    expect(lateOf(late, false)).toEqual(lateOf(late, true));
  });

  it('fail closed: an unknown outcome or a malformed hash is null, never a raw value', () => {
    expect(lateOf({ outcome: 'MAYBE', ...TX })).toBeNull();
    expect(lateOf({ outcome: 'CONFIRMED', txHash: 'NOT-HEX', txLt: TX.txLt })).toBeNull();
    expect(lateOf({ outcome: 'CONFIRMED', txHash: TX.txHash, txLt: 12 })).toBeNull();
    expect(lateOf({ outcome: 'CONFIRMED' })).toBeNull();
    expect(lateOf('CONFIRMED')).toBeNull();
    expect(lateOf(null)).toBeNull();
  });
});

describe('facts.ton.lateDestination', () => {
  it('the verdict and the destination transaction; orderStatus is not shown', () => {
    const written = {
      verdict: 'DESTINATION_ABORTED',
      destTxHash: H('d'),
      orderStatus: 'DELIVERED',
    };
    expect(destinationOf(written)).toEqual({ verdict: 'DESTINATION_ABORTED', destTxHash: H('d') });
    expect(destinationOf({ verdict: 'NOT_PAID', destTxHash: null, orderStatus: 'NONE' })).toEqual({
      verdict: 'NOT_PAID',
      destTxHash: null,
    });
  });

  it('fail closed: an unknown verdict or a malformed hash is null', () => {
    expect(destinationOf({ verdict: 'LOST', destTxHash: null })).toBeNull();
    expect(destinationOf({ verdict: 'NOT_PAID', destTxHash: 'x' })).toBeNull();
    expect(destinationOf({ verdict: 'NOT_PAID' })).toBeNull();
    expect(destinationOf([])).toBeNull();
  });
});

function emptyTon() {
  return {
    toAddress: null,
    amountNanoTon: null,
    bounce: null,
    expiry: null,
    lateBounce: null,
    late: null,
    lateDestination: null,
    witnessConflict: false,
  };
}
