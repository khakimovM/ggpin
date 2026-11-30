// Read side of `/api/v1/admin/orders/*` (docs/04 "Admin" — orders; docs/09 §2; plan S10c). The
// order, attempt and TON transfer shapes follow phase 5 (order-admin.repository.ts,
// cli/order-view.ts, schema.prisma), checked against the merged code in 9-B. Never on the wire:
// `providerRef`, the idempotency key, request hashes, the signed BOC, an adapter's raw secrets (an
// attempt shows only `AdminAttemptFactsSchema`). SUPPORT never sees cost or profit (D-78 (10)).
import { z } from 'zod';
import { ResourceIdSchema } from '../common-schemas';
import { SignedTiyinStringSchema, TiyinStringSchema } from '../money-schemas';
import { orderStatusSchema } from '../order-state';
import { LEDGER_REF_TYPES, LedgerKindSchema } from '../wallet/ledger-schemas';
import { AdminAttemptFactsSchema, AdminTonTransferSchema } from './admin-order-ton-schemas';
import {
  AdminNoteSchema,
  AdminSearchSchema,
  IsoDateTimeSchema,
  MinorUnitsStringSchema,
  RANGE_ORDER_ISSUE,
  adminDateRangeShape,
  adminPageQueryShape,
  isOrderedRange,
} from './admin-common-schemas';

const CountSchema = z.number().int().min(0);
const AdapterCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/);
const DIGITS = /^\d{1,19}$/;

/** `?status=PAID,QUEUED` like the user route (docs/04 Q-C): one or more raw statuses. */
const StatusListSchema = z
  .string()
  .max(200)
  .transform((value) => value.split(','))
  .pipe(z.array(orderStatusSchema).min(1).max(9));

/** `q`: `#1042` (order number), `@username`, or a TON transaction hash. */
export const AdminOrderListQuerySchema = z
  .strictObject({
    ...adminPageQueryShape,
    ...adminDateRangeShape,
    status: StatusListSchema.optional(),
    productId: ResourceIdSchema.optional(),
    adapter: AdapterCodeSchema.optional(),
    userId: ResourceIdSchema.optional(),
    minTiyin: TiyinStringSchema.optional(),
    maxTiyin: TiyinStringSchema.optional(),
    q: AdminSearchSchema.optional(),
  })
  .refine(isOrderedRange, RANGE_ORDER_ISSUE)
  .refine(
    // Guarded: a refinement may run after a field already failed, and BigInt("1.5") throws.
    (q) =>
      q.minTiyin === undefined ||
      q.maxTiyin === undefined ||
      !DIGITS.test(q.minTiyin) ||
      !DIGITS.test(q.maxTiyin) ||
      BigInt(q.minTiyin) <= BigInt(q.maxTiyin),
    { message: 'minTiyin must not exceed maxTiyin', path: ['minTiyin'] },
  );
export type AdminOrderListQuery = z.infer<typeof AdminOrderListQuerySchema>;

export const AdminOrderRowSchema = z.strictObject({
  id: ResourceIdSchema,
  number: z.number().int().min(1),
  createdAt: IsoDateTimeSchema,
  user: z.strictObject({ id: ResourceIdSchema, username: z.string().nullable() }),
  product: z.strictObject({ id: ResourceIdSchema, slug: z.string(), name: z.string() }),
  sku: z.strictObject({ id: ResourceIdSchema, label: z.string() }).nullable(),
  quantity: z.number().int().min(1),
  recipient: z.strictObject({
    displayName: z.string().nullable(),
    fields: z.record(z.string(), z.string()),
  }),
  priceTiyin: TiyinStringSchema,
  discountTiyin: TiyinStringSchema,
  totalTiyin: TiyinStringSchema,
  /** The locked cost in its own currency (`USDT` micro, `TON` nano, ...). */
  costCurrency: z.string().max(8),
  /** Null for SUPPORT, who never sees cost or profit (D-78 (10)). */
  costMinor: MinorUnitsStringSchema.nullable(),
  /**
   * total − cost in so'm at the order's FX snapshot; null until DELIVERED, and always null for
   * SUPPORT (D-78 (10)). May be negative.
   */
  profitTiyin: SignedTiyinStringSchema.nullable(),
  status: orderStatusSchema,
  statusReason: z.string().max(64).nullable(),
  /** The adapter of the latest attempt; null before the first one. */
  adapter: AdapterCodeSchema.nullable(),
  deliveredAt: IsoDateTimeSchema.nullable(),
});
export type AdminOrderRow = z.infer<typeof AdminOrderRowSchema>;

export const AdminOrderListResponseSchema = z.array(AdminOrderRowSchema);
export type AdminOrderListResponse = z.infer<typeof AdminOrderListResponseSchema>;

export const ADMIN_ATTEMPT_STATUSES = [
  'SENDING',
  'SENT',
  'CONFIRMED',
  'FAILED',
  'UNKNOWN',
] as const;
/**
 * The longest free text the order page carries in each field (SA #4): the server scrubs secrets
 * out of it (`scrubSecretsInText`) and cuts it to this length, `[Truncated]` included.
 */
export const ADMIN_ORDER_TEXT_LIMITS = Object.freeze({
  error: 2_000,
  externalRef: 256,
  note: 1_000,
  actor: 128,
} as const);
const LIMITS = ADMIN_ORDER_TEXT_LIMITS;

export const AdminOrderDetailResponseSchema = AdminOrderRowSchema.extend({
  events: z.array(
    z.strictObject({
      from: orderStatusSchema.nullable(),
      to: orderStatusSchema,
      /** SYSTEM | RECONCILER | ADMIN | ADMIN:<id> (phase 5 transitionOrder). */
      actor: z.string().max(LIMITS.actor),
      note: z.string().max(LIMITS.note).nullable(),
      createdAt: IsoDateTimeSchema,
    }),
  ),
  attempts: z.array(
    z.strictObject({
      id: ResourceIdSchema,
      attemptNo: z.number().int().min(1),
      adapter: AdapterCodeSchema,
      status: z.enum(ADMIN_ATTEMPT_STATUSES),
      externalRef: z.string().max(LIMITS.externalRef).nullable(),
      error: z.string().max(LIMITS.error).nullable(),
      facts: AdminAttemptFactsSchema,
      createdAt: IsoDateTimeSchema,
    }),
  ),
  tonTransfers: z.array(AdminTonTransferSchema),
  ledger: z.array(
    z.strictObject({
      id: ResourceIdSchema,
      kind: LedgerKindSchema,
      amountTiyin: SignedTiyinStringSchema,
      refType: z.enum(LEDGER_REF_TYPES),
      createdAt: IsoDateTimeSchema,
    }),
  ),
  /**
   * Money already returned to the wallet for this order: its REFUND entries on `ORDER/<orderId>`
   * and on `ADMIN_ACTION/<AuditLog.id>` of its partial refunds (D-78 (9)).
   */
  refundedTiyin: TiyinStringSchema,
  quote: z.strictObject({
    id: ResourceIdSchema,
    priceTiyin: TiyinStringSchema,
    /** Both null for SUPPORT (D-78 (10)). */
    costMinor: MinorUnitsStringSchema.nullable(),
    maxCostMinor: MinorUnitsStringSchema.nullable(),
    costCurrency: z.string().max(8),
    createdAt: IsoDateTimeSchema,
    expiresAt: IsoDateTimeSchema,
  }),
  fxRate: z.strictObject({
    id: ResourceIdSchema,
    pair: z.string(),
    /** Null for a reader without `orders.cost` (SUPPORT, SA #1). */
    rate: z.string().nullable(),
    source: z.string(),
    createdAt: IsoDateTimeSchema,
  }),
  notes: z.array(AdminNoteSchema),
});
export type AdminOrderDetailResponse = z.infer<typeof AdminOrderDetailResponseSchema>;

/** `GET /admin/orders/review-queue`: NEEDS_REVIEW and HELD, oldest first. */
export const AdminReviewQueueQuerySchema = z.strictObject({
  ...adminPageQueryShape,
  status: z.enum(['NEEDS_REVIEW', 'HELD']).optional(),
});
export type AdminReviewQueueQuery = z.infer<typeof AdminReviewQueueQuerySchema>;

export const AdminReviewQueueResponseSchema = z.array(
  AdminOrderRowSchema.extend({
    /** When the order entered its current status (its last OrderEvent). */
    enteredAt: IsoDateTimeSchema,
    ageSec: CountSchema,
  }),
);
export type AdminReviewQueueResponse = z.infer<typeof AdminReviewQueueResponseSchema>;

export * from './admin-order-ton-schemas';
