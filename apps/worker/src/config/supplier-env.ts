import type { WorkerRole } from '@repo/shared';
import { z } from 'zod';

// The limits of the game and reseller suppliers paid from a USDT balance (D-108 (7)). Each has a
// default, so an env written before them boots as it did.
// - SUPPLIER_MAX_DAILY_MICRO_USDT: the most ONE supplier is paid in any 24 hours (micro-USDT, 500 USDT by
//   default). Checked under a lock in the transaction that commits the attempt, unclear attempts
//   included (supplier-spend.ts); over it the order is HELD (LIMIT_DAILY), never sent.
// - SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT: the most one supplier's own "failed" / "refunded" may
//   refund to customers without a human in any 24 hours (micro-USDT of cost, 50 USDT by default).
//   Over it the order goes to NEEDS_REVIEW and the owner is told (supplier-refund-cap.ts). It is not
//   part of the spend limit: the money came back, and wrong player ids must not stop the sales.
// - SUPPLIER_CONFIRM_TIMEOUT_MS: how long an order the supplier accepted is followed, from the moment
//   its attempt was committed (45 minutes by default; BuyPin tops up within 30). Then NEEDS_REVIEW.
//   Between 5 minutes and 6 hours, so a typo neither gives up at once nor hides an order for days.

export const SUPPLIER_MAX_DAILY_DEFAULT_MICRO_USDT = 500_000_000n;
export const SUPPLIER_MAX_AUTO_REFUND_DAILY_DEFAULT_MICRO_USDT = 50_000_000n;
export const SUPPLIER_CONFIRM_TIMEOUT_DEFAULT_MS = 2_700_000;
export const SUPPLIER_CONFIRM_TIMEOUT_MIN_MS = 300_000;
export const SUPPLIER_CONFIRM_TIMEOUT_MAX_MS = 21_600_000;

const microUsdt = (byDefault: bigint) =>
  z
    .string()
    .regex(/^[1-9]\d{0,17}$/, 'must be a positive integer written with digits only')
    .transform((text) => BigInt(text))
    .default(byDefault);

export const workerSupplierShape = {
  SUPPLIER_MAX_DAILY_MICRO_USDT: microUsdt(SUPPLIER_MAX_DAILY_DEFAULT_MICRO_USDT),
  SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT: microUsdt(
    SUPPLIER_MAX_AUTO_REFUND_DAILY_DEFAULT_MICRO_USDT,
  ),
  SUPPLIER_CONFIRM_TIMEOUT_MS: z.coerce
    .number()
    .int()
    .min(SUPPLIER_CONFIRM_TIMEOUT_MIN_MS)
    .max(SUPPLIER_CONFIRM_TIMEOUT_MAX_MS)
    .default(SUPPLIER_CONFIRM_TIMEOUT_DEFAULT_MS),
} as const;

/**
 * Settings that boot but cannot work as meant, logged as warnings once at boot (the bankfeed role
 * pays nobody, so it has none). A pack whose cost is above the daily limit but below the per-order
 * one passes the per-order check and is then HELD (LIMIT_DAILY) on every try: the owner should
 * lower SUPPLIER_MAX_PER_ORDER_MICRO_USDT or switch such packs off (deploy/vps/SECRETS-BUYPIN.md).
 * Never a boot refusal: today's production env, with the defaults, must keep booting.
 */
export function supplierLimitWarnings(env: {
  readonly WORKER_ROLE: WorkerRole;
  readonly SUPPLIER_MAX_PER_ORDER_MICRO_USDT: bigint;
  readonly SUPPLIER_MAX_DAILY_MICRO_USDT: bigint;
}): readonly string[] {
  if (env.WORKER_ROLE === 'bankfeed') return [];
  if (env.SUPPLIER_MAX_PER_ORDER_MICRO_USDT <= env.SUPPLIER_MAX_DAILY_MICRO_USDT) return [];
  return [
    'SUPPLIER_MAX_PER_ORDER_MICRO_USDT is above SUPPLIER_MAX_DAILY_MICRO_USDT: an order costing ' +
      'between the two is held on every try (LIMIT_DAILY); lower the per-order limit or switch ' +
      'such packs off',
  ];
}
