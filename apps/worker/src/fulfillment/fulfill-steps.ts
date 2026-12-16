import type { AttemptStatus } from '@repo/db';
import {
  exceedsCostCeiling,
  proofIsOperatorOnly,
  proofIsReconcilerOnly,
  proofJustifies,
  type CostCurrency,
  type NeedsReviewProof,
  type OrderStatusReason,
} from '@repo/shared';
import { Cell } from '@ton/core';
import { z } from 'zod';
import {
  AdapterTransientError,
  type AttemptJson,
  type PrepareResult,
  type PreparedFulfillment,
} from '../adapters/fulfillment-adapter';
import { FRAGMENT_ADAPTER } from '../pricing-sync/cost-sources/cost-source';
import { TonAddressError, parseOrderPayoutAddress, rawAddress } from '../ton/ton-address';

// Pure decisions of the fulfillment core (plan 6.6), kept apart from the I/O so each rule has a
// unit test of its own.

// The attempt cap (MAX_SEND_ATTEMPTS, which attempts count, the OWNER's release) is the shared rule
// of packages/shared orders/attempt-limit.ts (phase 5 S9b). Two attempts, not more: until the
// second, independent chain source exists (D-60 (2), S12) an EXPIRED verdict rests on one provider,
// and a false one would pay twice. A second "not sent" in a row says something is wrong, and a
// human or the reconciler (refund after HELD_MAX_AGE, D-56 (4)) decides.

/** 2100-01-01: a deadline beyond this is not a unix time any payee means. */
const LINK_DEADLINE_MAX_SEC = 4_102_444_800;

/** The TON payment instruction an adapter hands over in `PreparedFulfillment.request.ton`. */
export const TonInstructionSchema = z.strictObject({
  /** Raw or user-friendly; the TON module checks it against FRAGMENT_PAY_ADDRESSES. */
  toAddress: z.string().min(1).max(128),
  /** nanotons, a positive canonical decimal (money travels as strings). */
  amountNano: z.string().regex(/^[1-9][0-9]{0,30}$/),
  /** The message body the payee asked for, a BOC in base64. */
  payloadBoc: z.string().min(1).max(8_192),
  /**
   * The payee's own deadline (unix s): Fragment's link expiry (S8 round 2, CR #1 / SA H-1). The
   * TON module does not sign once a message could land after it. Required for FRAGMENT
   * (judgePrepared, the runner); the self-test and the TON module's own tests have none.
   */
  linkValidUntilSec: z.number().int().positive().max(LINK_DEADLINE_MAX_SEC).optional(),
});
export type TonInstruction = z.infer<typeof TonInstructionSchema>;

/** The instruction stored in an attempt's `request` (or prepared by an adapter), or null. */
export function tonInstructionOf(request: unknown): TonInstruction | null {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return null;
  const parsed = TonInstructionSchema.safeParse(Reflect.get(request, 'ton'));
  return parsed.success ? parsed.data : null;
}

/** Orders whose cost currency is TON are paid from the hot wallet (Fragment, D-56). */
export function isTonPaid(currency: CostCurrency): boolean {
  return currency === 'TON';
}

/** What the order allows fulfillment to pay (its stored ceiling, never recomputed: docs/06). */
export interface OrderCost {
  readonly costCurrency: CostCurrency;
  readonly costMinor: bigint;
  readonly maxCostMinor: bigint;
}

export interface CoreLimits {
  /** SUPPLIER_MAX_PER_ORDER_MICRO_USDT (rules/45 "Limits"). */
  readonly supplierMaxPerOrderMicroUsdt: bigint;
  /** FRAGMENT_PAY_ADDRESSES, raw (the TON module's TON_PAY_ADDRESSES set). */
  readonly payAddresses: ReadonlySet<string>;
}

export type PreparedVerdict =
  | { readonly kind: 'SEND' }
  | { readonly kind: 'HOLD'; readonly reason: OrderStatusReason; readonly why: string };

function hold(reason: OrderStatusReason, why: string): Extract<PreparedVerdict, { kind: 'HOLD' }> {
  return { kind: 'HOLD', reason, why };
}

/**
 * Whether a prepared payout may get its SENDING row, checked BEFORE anything is written (rules/45
 * steps 3 and 4). The TON limits and the balance are the TON module's: it checks them under its
 * own row locks, inside the signing transaction (S5).
 */
export function judgePrepared(
  order: OrderCost,
  prepared: PreparedFulfillment,
  limits: CoreLimits,
): PreparedVerdict {
  // docs/06 "Marshrut va tannarx chegarasi": no cross-currency comparison in phase 5.
  if (prepared.costCurrency !== order.costCurrency) {
    return hold('NO_ADAPTER', 'the adapter is paid in another currency than the order');
  }
  if (prepared.costMinor <= 0n) return hold('ADAPTER_ERROR', 'the adapter priced it at zero');
  const ceiling = { ...order };
  const actual = { currency: prepared.costCurrency, amountMinor: prepared.costMinor };
  if (exceedsCostCeiling(ceiling, actual)) return hold('PRICE_ABOVE_MAX', 'cost above maxCost');
  if (isTonPaid(prepared.costCurrency)) {
    const ton = tonInstructionOf(prepared.request);
    if (ton === null) return hold('ADAPTER_ERROR', 'no valid TON instruction');
    const problem = tonInstructionProblem(ton, limits.payAddresses);
    if (problem !== null) return hold('ADAPTER_ERROR', problem);
    // The amount that is signed is the amount that was compared with the ceiling.
    if (BigInt(ton.amountNano) !== prepared.costMinor) {
      return hold('ADAPTER_ERROR', 'the TON amount differs from the prepared cost');
    }
    // A Fragment link expires; without its deadline the TON module could not refuse a late sign.
    if (prepared.adapter === FRAGMENT_ADAPTER && ton.linkValidUntilSec === undefined) {
      return hold('ADAPTER_ERROR', 'a Fragment payout without the link deadline');
    }
    // The TON module writes the signed message hash itself (S5): the attempt starts without one.
    if (prepared.externalRef !== null) return hold('ADAPTER_ERROR', 'a TON attempt with a ref');
    return { kind: 'SEND' };
  }
  if (prepared.costMinor > limits.supplierMaxPerOrderMicroUsdt) {
    return hold('LIMIT_PER_ORDER', 'above SUPPLIER_MAX_PER_ORDER_MICRO_USDT');
  }
  // rules/45 step 5: a supplier attempt is committed WITH its precomputed reference, so a crash
  // after the send can still be looked up.
  if (prepared.externalRef === null || prepared.externalRef.trim() === '') {
    return hold('ADAPTER_ERROR', 'a supplier attempt without a precomputed reference');
  }
  return { kind: 'SEND' };
}

/** The supplier code of an order priced by one (D-108; order-state.repository.ts reads it). */
export interface SupplierCode {
  /** The adapter whose price it was: a code means nothing to another supplier. */
  readonly adapter: string;
  /** The code of the cost row that priced the quote: the only one ever sent. Null: not recorded. */
  readonly priced: string | null;
  /** `Sku.supplierSku` now. */
  readonly current: string | null;
}

/**
 * Nothing is sent while the pack's code is not the one the customer's price was made for: the owner
 * changed it because the old one is wrong, or the new one costs something else. ADAPTER_ERROR, not
 * a releasable reason: waiting does not fix it. The owner puts the code back and retries the order,
 * or refunds it (after HELD_MAX_AGE_MS the reconciler does).
 */
export function supplierCodeHold(
  code: SupplierCode | null,
): Extract<PreparedVerdict, { kind: 'HOLD' }> | null {
  if (code === null || (code.priced !== null && code.priced === code.current)) return null;
  return hold('ADAPTER_ERROR', 'SUPPLIER_SKU_CHANGED');
}

/** A code goes only to the supplier that priced it; its route may come back (NO_ADAPTER). */
export function supplierCodeRouteHold(
  code: SupplierCode | null,
  adapter: string,
): Extract<PreparedVerdict, { kind: 'HOLD' }> | null {
  if (code === null || code.adapter === adapter) return null;
  return hold('NO_ADAPTER', 'the supplier that priced the code is not the one available');
}

/**
 * The same checks the TON module makes before it signs (audit L-4), made BEFORE the SENDING row
 * exists, so a bad instruction is a core hold and never an attempt: the payee parses as a
 * workchain-0 address in FRAGMENT_PAY_ADDRESSES, the payload is a BOC. pay() keeps its own checks.
 */
function tonInstructionProblem(ton: TonInstruction, payAddresses: ReadonlySet<string>) {
  try {
    const to = parseOrderPayoutAddress(ton.toAddress, 'the payout address');
    if (!payAddresses.has(rawAddress(to))) return 'the payee is not in FRAGMENT_PAY_ADDRESSES';
  } catch (error) {
    if (!(error instanceof TonAddressError)) throw error;
    return 'the payee is not a workchain-0 TON address';
  }
  try {
    Cell.fromBase64(ton.payloadBoc);
  } catch {
    return 'the payload is not a BOC';
  }
  return null;
}

/** The cell hash (hex) of a TON instruction's payload, or null (not TON-paid, no valid BOC). */
export function tonPayloadHashOf(request: unknown): string | null {
  const ton = tonInstructionOf(request);
  if (ton === null) return null;
  try {
    return Cell.fromBase64(ton.payloadBoc).hash().toString('hex');
  } catch {
    return null;
  }
}

/** Delta CR #4: a TON-paid order whose payload hash cannot be read is held before any attempt. */
export const TON_PAYLOAD_UNREADABLE = hold('ADAPTER_ERROR', 'the TON payload hash cannot be read');

/**
 * The payload hash a TON-paid attempt is keyed by (one payload = one order); null when the order
 * is not TON-paid; undefined when it is TON-paid but the hash cannot be read (fail-closed: the
 * caller holds the order, never sends a payload no duplicate check could see).
 */
export function payloadHashFor(
  currency: CostCurrency,
  request: unknown,
): string | null | undefined {
  if (!isTonPaid(currency)) return null;
  return tonPayloadHashOf(request) ?? undefined;
}

/**
 * The attempt's `request`: the adapter's, plus the re-checked handle (fulfill-recipient.ts) and the
 * TON payload hash when there are any; null when the request is not an object to carry them.
 */
export function attemptRequestOf(
  request: AttemptJson,
  extra: Readonly<Record<string, string | null>>,
): AttemptJson | null {
  const keys = Object.entries(extra).filter(
    (entry): entry is [string, string] => entry[1] !== null,
  );
  if (keys.length === 0) return request;
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return null;
  return { ...request, ...Object.fromEntries(keys) };
}

/**
 * The hold of a prepare that threw through the job's last try (S8 round 2, owner 2026-11-30): a
 * transient adapter failure (AdapterTransientError, by class) is NO_ADAPTER, released by the order
 * reconciler once a route is healthy; anything else ADAPTER_ERROR (an owner looks).
 */
export function prepareFailureHold(error: unknown): Extract<PreparedVerdict, { kind: 'HOLD' }> {
  return error instanceof AdapterTransientError
    ? hold('NO_ADAPTER', 'the provider stayed unavailable through the last retry')
    : hold('ADAPTER_ERROR', 'prepare failed through the last retry');
}

/** The hold of a REFUSED prepare: ADAPTER_ERROR with the adapter's fixed code (CR #14). */
export function refusedHold(
  result: Extract<PrepareResult, { status: 'REFUSED' }>,
): Extract<PreparedVerdict, { kind: 'HOLD' }> {
  return hold('ADAPTER_ERROR', `PROVIDER_REFUSED_${result.code ?? 'UNSPECIFIED'}`);
}

/**
 * Whether a supplier's "not sent" proof lets the core fail the attempt and try again by itself
 * (CR M2, audit L-1). Never an operator-only proof (MANUAL needs an OWNER with the OTP) nor a TON
 * proof (a supplier cannot speak for our chain). Nor a SUPPLIER_STATUS one (D-108): it is bound to the
 * stored supplier order id and refunds (fulfill-supplier-order.runner.ts), it never allows a second
 * payout. No other supplier proof kind exists, so every supplier NOT_SENT is NEEDS_REVIEW.
 */
export function supplierNotSentProven(proof: NeedsReviewProof): boolean {
  return (
    proofJustifies(proof, 'FAILED') &&
    !proofIsOperatorOnly(proof) &&
    !proofIsReconcilerOnly(proof) &&
    !proof.kind.startsWith('TON_')
  );
}

/** An attempt that may have been sent: followed, never paid again (rules/45 step 2). */
export function isLiveAttempt(status: AttemptStatus): boolean {
  return status === 'SENDING' || status === 'SENT' || status === 'UNKNOWN';
}

/** BullMQ: `attemptsMade` counts the finished attempts, so this run is number attemptsMade + 1. */
export function isFinalAttempt(attemptsMade: number, attempts: number | undefined): boolean {
  return attemptsMade + 1 >= (attempts ?? 1);
}

/** The amount a PURCHASE entry of the order must carry: what the customer paid, negative. */
export function purchaseAmountOf(order: {
  readonly priceTiyin: bigint;
  readonly discountTiyin: bigint;
}): bigint {
  return -(order.priceTiyin - order.discountTiyin);
}

/** A retryable "not now" (busy order, a pre-send error): the job's backoff tries again. */
export class RetryLaterError extends Error {
  constructor(readonly why: string) {
    super(`fulfill-order: retry later (${why})`);
    this.name = 'RetryLaterError';
  }
}
