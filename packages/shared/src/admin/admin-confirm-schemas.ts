// `POST /api/v1/admin/confirmations` (docs/04 "Admin" — confirmations; D-63 (4)): issues the
// acting admin's one-time code for ONE action. The body names the action and EVERY value the code
// will be bound to: the server binds sha256 of the canonical JSON of the whole parsed body
// (`adminConfirmationCanonical`) plus `adminId` and `sessionId`, and the action recomputes the
// same body from its own request and compares (review SA-M2, CR-H2). Flags are never taken from
// the client: the server computes them under its locks (CLI rule).
import { z } from 'zod';
import { IdempotencyKeySchema, ResourceIdSchema } from '../common-schemas';
import { TiyinStringSchema } from '../money-schemas';
import { TonJumpLimitBpsSchema } from '../pricing/fx-jump-limit';
import {
  AdminNameSchema,
  AdminReasonSchema,
  AdminAdjustAmountSchema,
  PositiveTiyinStringSchema,
  TelegramIdStringSchema,
} from './admin-common-schemas';
import {
  ONE_CREDIT_TARGET_ISSUE,
  adminCreditTargetShape,
  isOneCreditTarget,
} from './admin-payments-schemas';
import {
  AdminMinMarginTiyinSchema,
  AdminSkuCreateBodySchema,
  AdminSkuQuantitySchema,
  MarkupBpsSchema,
} from './admin-catalog-schemas';
import { adminMarkupBoundShape } from './admin-markup-schemas';
import { AdminSupplierSkuSchema } from './admin-supplier-sku';
import { AdminTxHashSchema } from './admin-orders-schemas';
import { AdminResolveProofSchema } from './admin-resolve-proof-schemas';
import { AdminConfirmSetSchema } from './admin-users-schemas';
import { PanelAssignableRoleSchema } from './admin-roles';
import { ADMIN_MANUAL_FX_PAIRS, AdminManualFxRateSchema } from './admin-settings-schemas';

const moneyAction = <A extends string>(action: A) =>
  z.strictObject({
    action: z.literal(action),
    targetId: ResourceIdSchema,
    /** The amount as the admin re-typed it; the action re-checks it against the real one. */
    amountTiyin: PositiveTiyinStringSchema,
  });

const targetOnly = <A extends string>(action: A) =>
  z.strictObject({ action: z.literal(action), targetId: ResourceIdSchema });

export const AdminConfirmationBodySchema = z.discriminatedUnion('action', [
  moneyAction('orders.cancel'),
  moneyAction('orders.failAndRefund'),
  z.strictObject({
    action: z.literal('orders.refund'),
    targetId: ResourceIdSchema,
    /** FULL: the re-typed remaining total; PARTIAL: the re-typed partial amount. */
    amountTiyin: PositiveTiyinStringSchema,
    mode: z.enum(['FULL', 'PARTIAL']),
    returnTxHash: AdminTxHashSchema.optional(),
  }),
  moneyAction('payments.reverse'),
  z.strictObject({
    action: z.literal('orders.resolve'),
    targetId: ResourceIdSchema,
    /** The order total (a FAILED exit refunds it). */
    amountTiyin: TiyinStringSchema,
    outcome: z.enum(['DELIVERED', 'FAILED']),
    proof: AdminResolveProofSchema,
    deliveredOutsideSystem: z.boolean().default(false),
    /** The proof's digest includes its reason (phase 5 `proofDigest`), so the code binds it too. */
    reason: AdminReasonSchema,
  }),
  z
    .strictObject({
      action: z.literal('payments.reviewCredit'),
      targetId: ResourceIdSchema,
      amountTiyin: PositiveTiyinStringSchema,
      ...adminCreditTargetShape,
      confirmOverride: z.boolean().default(false),
      bankVerified: z.boolean().default(false),
    })
    .refine(isOneCreditTarget, ONE_CREDIT_TARGET_ISSUE),
  z.strictObject({
    action: z.literal('users.adjustWallet'),
    targetId: ResourceIdSchema,
    amountTiyin: AdminAdjustAmountSchema,
    confirmOverrideSet: AdminConfirmSetSchema.optional(),
    /** The open orders' set id (I-5): the action's own field, bound like every other one. */
    confirmOpenOrdersSet: AdminConfirmSetSchema.optional(),
    /**
     * The owner CLI's adjust target contains the idempotency key (wallet-admin.input.ts); the
     * action's `Idempotency-Key` header must equal it, so one code moves money once.
     */
    idempotencyKey: IdempotencyKeySchema,
  }),
  z.strictObject({
    action: z.literal('cards.resume'),
    targetId: ResourceIdSchema,
    /** The CLI's `--confirm-override` / `--confirm-security-pause` (D-65 D3). */
    confirmOverride: z.boolean().default(false),
    confirmSecurityPause: z.boolean().default(false),
  }),
  // A retire always needs the code; a limit only when it lowers one (owner decision 2026-11-18).
  z.strictObject({
    action: z.literal('cards.retire'),
    targetId: ResourceIdSchema,
    emergency: z.boolean().default(false),
  }),
  z.strictObject({
    action: z.literal('cards.limit'),
    targetId: ResourceIdSchema,
    receiveLimitTiyin: PositiveTiyinStringSchema,
    monthlyLimitTiyin: PositiveTiyinStringSchema.nullable().optional(),
  }),
  z.strictObject({
    action: z.literal('fx.set'),
    /** Bound: the pair and the rate itself (a code for 12 650 does not set 99 999). */
    pair: z.enum(ADMIN_MANUAL_FX_PAIRS),
    rate: AdminManualFxRateSchema,
  }),
  // Only raising the limit asks for the code; the server also binds the limit it raises from.
  z.strictObject({
    action: z.literal('fx.jumpLimit'),
    maxJumpBps: TonJumpLimitBpsSchema,
  }),
  z.strictObject({
    action: z.literal('admins.create'),
    telegramId: TelegramIdStringSchema,
    name: AdminNameSchema,
    role: PanelAssignableRoleSchema,
  }),
  z
    .strictObject({
      action: z.literal('admins.update'),
      targetId: ResourceIdSchema,
      name: AdminNameSchema.optional(),
      role: PanelAssignableRoleSchema.optional(),
      isActive: z.boolean().optional(),
    })
    .refine((b) => b.name !== undefined || b.role !== undefined || b.isActive !== undefined, {
      message: 'nothing to change',
      path: [],
    }),
  targetOnly('admins.sessionsRevoke'),
  targetOnly('sessions.revoke'),
  // K15 A-3: lifting a block or a purchase freeze, always the code.
  targetOnly('users.unblock'),
  targetOnly('users.unfreeze'),
  // D-106: a broadcast send, always the code, bound to the broadcast.
  targetOnly('broadcasts.send'),
  // K15 A-3, D-109: a SKU edit that changes a price field, or the quantity / supplier SKU of a
  // package that has a fixed price or a supplier SKU. The code binds those fields exactly as the PATCH sends them (an absent
  // field stays absent; `null` removes the fixed price), so a code for one price or size cannot
  // save another. Labels, tab, sort and isActive need no code and are not bound.
  z
    .strictObject({
      action: z.literal('catalog.skuUpdate'),
      targetId: ResourceIdSchema,
      markupBps: MarkupBpsSchema.optional(),
      minMarginTiyin: AdminMinMarginTiyinSchema.optional(),
      fixedPriceTiyin: TiyinStringSchema.nullable().optional(),
      quantity: AdminSkuQuantitySchema.optional(),
      supplierSku: AdminSupplierSkuSchema.optional(),
    })
    .refine(
      (b) =>
        b.markupBps !== undefined ||
        b.minMarginTiyin !== undefined ||
        b.fixedPriceTiyin !== undefined ||
        b.quantity !== undefined ||
        b.supplierSku !== undefined,
      { message: 'no bound field', path: [] },
    ),
  // K15 A-3 + delta review SA M-2: EVERY new package needs the code (targetId: the product), not
  // only one with a fixed price: a formula package with markup 0 / margin 0 next to a deactivated
  // old one would otherwise reprice a product without it. Bound: every field the create sends
  // (the POST body without reason and otp), exactly as sent.
  z.strictObject({
    action: z.literal('catalog.skuCreate'),
    targetId: ResourceIdSchema,
    ...AdminSkuCreateBodySchema.omit({ reason: true, otp: true }).shape,
  }),
  // One markup for a product's formula packages (targetId: the product): always the code, bound to
  // the markup and to the packages as the admin saw them, so it saves nothing else.
  z.strictObject({
    action: z.literal('catalog.productMarkup'),
    targetId: ResourceIdSchema,
    ...adminMarkupBoundShape,
  }),
]);
export type AdminConfirmationBody = z.infer<typeof AdminConfirmationBodySchema>;

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .filter((key) => record[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(record[key])]),
    );
  }
  return value;
}

/**
 * The text the code is bound to: the PARSED body (defaults filled) as JSON with sorted keys and
 * absent fields dropped. The server hashes it (sha256) together with `adminId` and `sessionId`;
 * the action builds the same body from its own request, so any changed field breaks the match.
 */
export function adminConfirmationCanonical(body: AdminConfirmationBody): string {
  return adminCanonicalJson(body);
}

/** The same canonical JSON for a body not yet in the union (the supplier key slice, D-120). */
export function adminCanonicalJson(value: unknown): string {
  return JSON.stringify(canonical(value));
}

/**
 * `challengeId` (128 bits, hex) goes back to the browser (the HTTP form of D-46): on its own it is
 * worth nothing — the code from the admin's Telegram, the same session and the same binding are
 * needed. Valid `expiresInSec` (180, like every code), one use, 5 attempts.
 */
export const AdminConfirmationResponseSchema = z.strictObject({
  challengeId: z.string().regex(/^[0-9a-f]{32}$/),
  expiresInSec: z.number().int().min(1),
});
export type AdminConfirmationResponse = z.infer<typeof AdminConfirmationResponseSchema>;
