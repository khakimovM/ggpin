import {
  SUPPLIER_STATUS_PROOF_REASON,
  recipientFieldsOf,
  scrubSecretsInText,
  type SupplierFinalStatus,
  type SupplierStatusProof,
} from '@repo/shared';
import {
  comparableFormValue,
  hasSupplierOrders,
  type SupplierConfirmResult,
} from '../adapters/supplier-orders';
import type { FulfillmentAdapter, PreparedFulfillment } from '../adapters/fulfillment-adapter';
import type { AttemptRow } from './attempt-rows';

// The fixed rules of an order at a supplier without an idempotency key (D-108). Pure.

/** Why a fresh attempt at such a supplier must not be made, or null. */
export function supplierOnceProblem(
  orderId: string,
  adapter: FulfillmentAdapter,
  previous: readonly AttemptRow[],
  prepared: PreparedFulfillment,
): string | null {
  if (!hasSupplierOrders(adapter)) return null;
  // One POST in the life of an order: an earlier attempt, whatever became of it, used it up.
  if (previous.length > 0) return 'SUPPLIER_ORDER_ALREADY_TRIED';
  // With the order id inside, UNIQUE (adapter, externalRef) makes the database refuse a second one.
  if (prepared.externalRef === null || !prepared.externalRef.includes(orderId)) {
    return 'SUPPLIER_REFERENCE_WITHOUT_ORDER_ID';
  }
  return null;
}

/**
 * When to look again at an order that is still with the supplier: most are done in seconds or a few
 * minutes, the slow ones need no hurry. Never later than the deadline (`leftMs`).
 */
export function supplierWaitMs(ageMs: number, leftMs: number): number {
  const step = ageMs < 120_000 ? 15_000 : ageMs < 600_000 ? 30_000 : 60_000;
  return Math.max(1_000, Math.min(step, leftMs));
}

/**
 * Whether a supplier's order list may show these two supplier codes as the same pack. A list names
 * the pack, not the game it is in (BuyPin: `product_id` only), so `pubg-a/60uc` and `pubg-b/60uc`
 * cannot be told apart there: the last part of a code decides.
 */
export function mayBeSameListedPack(a: string | null, b: string | null): boolean {
  const pack = (code: string | null): string | null =>
    code === null ? null : code.slice(code.lastIndexOf('/') + 1);
  return pack(a) === pack(b);
}

/**
 * Whether two stored recipients may be the same game account. The confirmed form values decide
 * (player id, zone), never our own opaque handle: that one differs between two products or two
 * adapters that top up the same player. They are different only when a key BOTH carry differs; a
 * zone only one of them names, or no common key at all, says "may be the same" (it costs a review).
 */
export function maySameRecipient(
  a: Readonly<Record<string, string | undefined>>,
  b: Readonly<Record<string, string | undefined>>,
): boolean {
  const other = recipientFieldsOf(b);
  return Object.entries(recipientFieldsOf(a)).every(([key, value]) => {
    const theirs = other[key];
    return theirs === undefined || comparableFormValue(theirs) === comparableFormValue(value);
  });
}

/** The answer to `confirm` if it is about the order we asked about, else UNKNOWN. */
export function checkedConfirm(
  answer: SupplierConfirmResult,
  supplierOrderId: string,
): SupplierConfirmResult {
  if (answer.status === 'UNKNOWN' || answer.status === 'PROVIDER_FAILED') return answer;
  if (answer.supplierOrderId === supplierOrderId) return answer;
  return { status: 'UNKNOWN', detail: 'SUPPLIER_ORDER_MISMATCH' };
}

const MAX_ANSWER_TEXT = 300;

/** What a supplier said about an unclear `send`, fit to be stored and logged. */
export function supplierAnswerText(detail: string | undefined): string {
  return scrubSecretsInText(
    (detail ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim(),
    MAX_ANSWER_TEXT,
  );
}

/**
 * The proof of a final status, built by the CORE from the stored id and the database clock read
 * before the question: an adapter can say what the supplier answered, never about which order.
 */
export function supplierStatusProofOf(
  adapter: string,
  supplierOrderId: string,
  status: SupplierFinalStatus,
  observedAt: Date,
): SupplierStatusProof {
  return {
    kind: 'SUPPLIER_STATUS',
    adapter,
    supplierOrderId,
    status,
    observedAt: observedAt.toISOString(),
    reason: SUPPLIER_STATUS_PROOF_REASON,
  };
}
