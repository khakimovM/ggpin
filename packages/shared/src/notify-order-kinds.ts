// The order half of the `notify` job contract (split from notify.ts, phase 9 S10h): the kinds the
// customer hears about, their job schemas and their stable job ids. Ids only, never an amount:
// the API reads the amount from the ledger when it renders the text (see notify.ts).
import { z } from 'zod';
import { tgOutboxJobId } from './tg-outbox';

// Ids end up in BullMQ job ids, which cannot take ':' or '-' segments (see tgOutboxJobId), so the
// schema rejects what the id builder would reject. Prisma cuid ids always fit.
export const NotifyIdSegmentSchema = z.string().regex(/^[A-Za-z0-9_]{1,64}$/);

/** Order events whose `refId` is the order id (phase 5; the cancel and refund ones, S10h). */
export const WHOLE_ORDER_NOTIFY_KINDS = [
  'ORDER_ACCEPTED',
  'ORDER_DELIVERED',
  'ORDER_REVIEW',
  'ORDER_REFUNDED',
  /** An admin cancelled the order and the paid amount went back to the wallet. */
  'ORDER_CANCELLED',
  /** An admin refunded the whole price of a delivered order. */
  'ORDER_REFUNDED_AFTER_DELIVERY',
] as const;

/** A partial refund of a delivered order: `refId` is `<orderId>_<auditId>`, one per admin action. */
export const PARTIAL_REFUND_NOTIFY_KIND = 'ORDER_PARTIAL_REFUND';

export const ORDER_NOTIFY_KINDS = [
  ...WHOLE_ORDER_NOTIFY_KINDS,
  PARTIAL_REFUND_NOTIFY_KIND,
] as const;
export type OrderNotifyKind = (typeof ORDER_NOTIFY_KINDS)[number];

// No userId: the API reads the order's owner and language from the Order row, so a job can
// never address another user. No amount: the API reads it from the database (ids only).
export const wholeOrderNotifySchema = z.strictObject({
  kind: z.enum(WHOLE_ORDER_NOTIFY_KINDS),
  /** The Order the customer is told about. */
  refId: NotifyIdSegmentSchema,
});

// Prisma cuid ids never contain '_', so the first '_' ends the order id.
const PARTIAL_REF = /^([A-Za-z0-9]{1,40})_([A-Za-z0-9]{1,40})$/;

export const partialRefundNotifySchema = z.strictObject({
  kind: z.literal(PARTIAL_REFUND_NOTIFY_KIND),
  /** `<orderId>_<auditId>`: the audit row of the refund, so two partial refunds never collide. */
  refId: NotifyIdSegmentSchema.regex(PARTIAL_REF),
});

/** The order and the audit row of an `ORDER_PARTIAL_REFUND` refId, or null. */
export function parsePartialRefundRef(
  refId: string,
): { readonly orderId: string; readonly auditId: string } | null {
  const match = PARTIAL_REF.exec(refId);
  const orderId = match?.[1];
  const auditId = match?.[2];
  return orderId === undefined || auditId === undefined ? null : { orderId, auditId };
}

/** The id suffix of each order notification: one message per order and event. */
const ORDER_NOTIFY_SUFFIX: Readonly<Record<OrderNotifyKind, readonly string[]>> = Object.freeze({
  ORDER_ACCEPTED: ['accepted'],
  ORDER_DELIVERED: ['delivered'],
  ORDER_REVIEW: ['review'],
  ORDER_REFUNDED: ['refunded'],
  ORDER_CANCELLED: ['cancelled'],
  ORDER_REFUNDED_AFTER_DELIVERY: ['refunded', 'after', 'delivery'],
  ORDER_PARTIAL_REFUND: ['partial', 'refund'],
});

/** `order-<refId>-<event>`: one id per logical order message (see notifyJobId in notify.ts). */
export function orderNotifyJobId(job: {
  readonly kind: OrderNotifyKind;
  readonly refId: string;
}): string {
  return tgOutboxJobId('order', job.refId, ...ORDER_NOTIFY_SUFFIX[job.kind]);
}
