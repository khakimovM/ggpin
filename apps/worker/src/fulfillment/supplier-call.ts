// One call to a supplier, bounded twice (D-108): the adapter's own timeout aborts the signal, and a
// little later the core stops waiting even for an adapter that ignores it. The order queue has one
// consumer, so a call that never ends would stop every other order.

/** The longest a supplier call may be allowed to take, whatever the adapter asks for. */
export const SUPPLIER_CALL_MAX_MS = 60_000;
/** How long after the abort an adapter may still hand over its result. */
export const SUPPLIER_CALL_GRACE_MS = 2_000;

export class SupplierCallTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`the supplier call did not end within ${String(timeoutMs)} ms`);
    this.name = 'SupplierCallTimeoutError';
  }
}

/** Rejects with the call's own error or SupplierCallTimeoutError; a late result is dropped. */
export async function boundedSupplierCall<T>(
  timeoutMs: number,
  call: (signal: AbortSignal) => Promise<T>,
  graceMs: number = SUPPLIER_CALL_GRACE_MS,
): Promise<T> {
  const limit = Math.max(1, Math.min(timeoutMs, SUPPLIER_CALL_MAX_MS));
  const controller = new AbortController();
  const abort = setTimeout(() => controller.abort(), limit);
  let giveUp: NodeJS.Timeout | undefined;
  const tooLate = new Promise<never>((_, reject) => {
    giveUp = setTimeout(() => reject(new SupplierCallTimeoutError(limit)), limit + graceMs);
  });
  try {
    return await Promise.race([call(controller.signal), tooLate]);
  } finally {
    clearTimeout(abort);
    clearTimeout(giveUp);
  }
}
