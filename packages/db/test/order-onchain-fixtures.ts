import type { TonTransferStatus, Tx } from '../src/index';
import { PRICE, bouncedProof, notDebitedProof, unmatchedProof } from './order-fixtures';

// Shared by order-status-guard-onchain.e2e.test.ts (moved out, P11-S6 round 6: files <= 300 lines).
// The full proof of each transfer, as resolveNeedsReview writes it into the audit row (I-1: the SQL
// check compares the transaction, the return transaction and the resolver type, not just the kind).
export const REVIEW_ONLY = [
  ['ONCHAIN_FAILED', 'TON_NOT_DEBITED', notDebitedProof],
  ['BOUNCED', 'TON_BOUNCED', bouncedProof],
  ['CONSUMED_UNMATCHED', 'TON_UNMATCHED_RESOLVED', unmatchedProof],
] as const satisfies readonly (readonly [TonTransferStatus, string, unknown])[];

export const refundIn = (tx: Tx, order: { id: string; userId: string }) =>
  tx.ledgerEntry.create({
    data: {
      userId: order.userId,
      kind: 'REFUND',
      amountTiyin: PRICE,
      refType: 'ORDER',
      refId: order.id,
    },
  });
