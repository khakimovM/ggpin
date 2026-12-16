import type { FulfillmentAdapter } from '../adapters/fulfillment-adapter';
import type { WorkerConfig } from '../config/config.module';
import type { TonPayRequest, TonPayResult } from '../ton/ton-payout';

// Injection tokens of the fulfillment core (phase 5 S4). Which adapters exist is decided by one
// factory (fulfillment.module.ts, plan §8); the TON payout comes from the TON module (S5) behind
// the narrow TonPayer interface, so the core never sees the wallet or the gateway.

/** `ProductRoute.adapter` code -> adapter. Empty when nothing may run (production dry run). */
export const FULFILL_ADAPTERS = Symbol('FULFILL_ADAPTERS');
export const FULFILL_TIMING = Symbol('FULFILL_TIMING');
export const FULFILL_HOOKS = Symbol('FULFILL_HOOKS');
/** The TON payout of an attempt: TonSenderService.pay (S5). */
export const TON_PAYER = Symbol('TON_PAYER');
/** The cooperative `lock:order:{id}` store (Redis; a granting store in the DB-fence tests). */
export const ORDER_LOCK_STORE = Symbol('ORDER_LOCK_STORE');

export type AdapterRegistry = ReadonlyMap<string, FulfillmentAdapter>;

export interface TonPayer {
  /** A throw means "outcome unknown" (ton-payout.ts): never a reason to fail, hold or refund. */
  pay(request: TonPayRequest): Promise<TonPayResult>;
}

export interface FulfillTiming {
  /** Pause between two supplier status looks. */
  readonly pollMs: number;
  /**
   * TON_CONFIRM_TIMEOUT_MS: how long a sent supplier payout is watched before NEEDS_REVIEW (the
   * TON wait itself is the TON module's, on the same setting).
   */
  readonly confirmTimeoutMs: number;
  /** TTL of `lock:order:{id}`; renewed while the run lasts, so a dead worker frees it soon. */
  readonly orderLockTtlMs: number;
  /**
   * Pause between the tries of a settle that met a held order lease (S9d fix, audit L-1): the
   * reconciler's short leases end within seconds, so the count is not lost to one of them.
   */
  readonly settleBusyPauseMs: number;
  /**
   * SUPPLIER_CONFIRM_TIMEOUT_MS: how long an order of a supplier without an idempotency key is
   * followed (supplier-orders.ts), from its SENDING commit. Such an order waits as a delayed job.
   */
  readonly supplierConfirmTimeoutMs: number;
  /** How long the run that sent such an order waits for it before it gives the queue back. */
  readonly supplierInlineWaitMs: number;
  /** An order missing from the supplier's list is "not there" only this long after it was sent. */
  readonly supplierLookupSettleMs: number;
  /** After a status call that failed, the supplier is not asked again for this long. */
  readonly supplierReadPauseMs: number;
}

export const DEFAULT_SUPPLIER_POLL_MS = 3_000;
/**
 * Shorter than the shortest wait of a stalled job (FULFILL_ORDER_LOCK_DURATION_MS / 2 = 120 s) and
 * than the job's first retries' total (5 + 10 + 20 + 40 s), so a dead worker's lease is gone by
 * the time its job runs again.
 */
export const DEFAULT_ORDER_LOCK_TTL_MS = 60_000;
export const DEFAULT_SETTLE_BUSY_PAUSE_MS = 1_000;
export const DEFAULT_SUPPLIER_INLINE_WAIT_MS = 15_000;
export const DEFAULT_SUPPLIER_LOOKUP_SETTLE_MS = 120_000;
export const DEFAULT_SUPPLIER_READ_PAUSE_MS = 30_000;

export function fulfillTimingOf(config: WorkerConfig): FulfillTiming {
  return {
    pollMs: DEFAULT_SUPPLIER_POLL_MS,
    confirmTimeoutMs: config.TON_CONFIRM_TIMEOUT_MS,
    orderLockTtlMs: DEFAULT_ORDER_LOCK_TTL_MS,
    settleBusyPauseMs: DEFAULT_SETTLE_BUSY_PAUSE_MS,
    supplierConfirmTimeoutMs: config.SUPPLIER_CONFIRM_TIMEOUT_MS,
    supplierInlineWaitMs: DEFAULT_SUPPLIER_INLINE_WAIT_MS,
    supplierLookupSettleMs: DEFAULT_SUPPLIER_LOOKUP_SETTLE_MS,
    supplierReadPauseMs: DEFAULT_SUPPLIER_READ_PAUSE_MS,
  };
}

/**
 * Death points of the core for the crash tests (a hook that throws stands for a process that died
 * right there). Production uses the no-op hooks.
 */
export interface FulfillHooks {
  /** After FulfillmentAttempt SENDING committed, before anything is signed or sent. */
  afterSendingCommitted(attemptId: string): Promise<void>;
}

export const NO_FULFILL_HOOKS: FulfillHooks = Object.freeze({
  afterSendingCommitted: () => Promise.resolve(),
});
