// The supplier's own final word on one of OUR supplier orders (D-108 (4), owner 2026-12-15): a
// documented `failed` / `refunded` says the top-up was not delivered and the money is back on our
// balance, so the customer is refunded without a human; `completed` says it was delivered.
//
// The proof names the order by the SUPPLIER's id. That id is written once on the attempt
// (`FulfillmentAttempt.supplierOrderId`), so whoever checks the proof (`bindProof` in @repo/db, the
// SQL guard, the row-level security of the audit row) compares it with the stored one. Without a
// stored id there is no such proof: "not found in their list" is never "not sent".
import { z } from 'zod';
import { NO_CONTROL_CHARS } from '../common-schemas';

/** The longest supplier order id we store (the same bound as the column's CHECK). */
export const SUPPLIER_ORDER_ID_MAX = 128;

/** Visible ASCII without spaces: an id is compared as text, so nothing invisible may be in it. */
export const SupplierOrderIdSchema = z
  .string()
  .max(SUPPLIER_ORDER_ID_MAX)
  .regex(/^[\x21-\x7e]+$/);

/** The supplier's documented FINAL answers that mean "not delivered, the money went back to us". */
export const SUPPLIER_NOT_DELIVERED_STATUSES = ['FAILED', 'REFUNDED'] as const;
export type SupplierNotDeliveredStatus = (typeof SUPPLIER_NOT_DELIVERED_STATUSES)[number];

/** Every final answer a proof may carry, ours in upper case (the adapter maps the supplier's). */
export const SUPPLIER_FINAL_STATUSES = ['COMPLETED', ...SUPPLIER_NOT_DELIVERED_STATUSES] as const;
export type SupplierFinalStatus = (typeof SUPPLIER_FINAL_STATUSES)[number];

export const supplierStatusProof = z.strictObject({
  kind: z.literal('SUPPLIER_STATUS'),
  /** `FulfillmentAttempt.adapter`: an id means nothing without the supplier it belongs to. */
  adapter: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/),
  /** `FulfillmentAttempt.supplierOrderId` of the order's own attempt. */
  supplierOrderId: SupplierOrderIdSchema,
  status: z.enum(SUPPLIER_FINAL_STATUSES),
  /** When we asked, by the DATABASE clock, read before the question was sent. */
  observedAt: z.iso.datetime(),
  reason: z.string().trim().min(1).max(500).regex(NO_CONTROL_CHARS),
});
export type SupplierStatusProof = z.infer<typeof supplierStatusProof>;

export function isSupplierNotDelivered(
  status: SupplierFinalStatus,
): status is SupplierNotDeliveredStatus {
  return status !== 'COMPLETED';
}

/** The `reason` of the proofs the worker builds itself (technical English, kept in the audit row). */
export const SUPPLIER_STATUS_PROOF_REASON =
  'the supplier reported a final status for the order id stored on the attempt';

/**
 * `FulfillmentAttempt.response` key of the proof that failed an attempt outside NEEDS_REVIEW. The SQL
 * guard (`ggpin_attempt_supplier_guard`) reads the same key; a test compares the two.
 */
export const SUPPLIER_STATUS_RESPONSE_KEY = 'supplierStatus';

/** `FulfillmentAttempt.error` of an attempt the supplier reported as not delivered. */
export const SUPPLIER_NOT_DELIVERED_ERROR = 'SUPPLIER_NOT_DELIVERED';
