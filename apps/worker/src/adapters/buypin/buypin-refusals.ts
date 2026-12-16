import type { SupplierDownCause } from '@repo/shared';

// BuyPin keeps not selling (audit M-2, D-1, D-2): the account may look healthy in `GET /me` while every
// purchase is turned down or gets no clear answer (an IP list, a blocked shop, a proxy's HTML 403).
// Each of them costs one paid order its only purchase and leaves it to a person, so after a few nothing
// more is sent for a while. The pause makes the adapter DOWN: nobody can start a new sale, an order
// that is already paid is held as NO_ADAPTER and released by the reconciler when the pause is over.
//
// - A refused key (BuyPin's own 401 or 403) is enough at once: it is never about one order.
// - Anything else (another refusal, an unclear answer) may be about one customer's player id, so
//   DIFFERENT customers are counted, not orders: whoever repeats a bad id counts once and cannot stop
//   the shop for the others. The core's short pause after an unclear answer (30 s to 5 min,
//   supplier-pause.ts) does not look at who bought.
// - After a pause the count starts again, and two different customers are enough for the next, longer
//   one: one customer cannot prolong it, and a shop that is really closed costs few orders.
// - Only a PROVEN success ends it all, the length of the pauses too: an answer that names the order
//   BuyPin created. An unclear answer whose order is found in the list later is no such proof: the next
//   customer would be answered as unclearly.
//
// In memory: a restarted worker finds out again. The customers' ids stay here and are never logged.

/** Different customers in a row without one success: the first pause. */
export const BUYPIN_FAILED_CUSTOMERS = 3;
/** The same since a pause ended: the next one. */
export const BUYPIN_FAILED_CUSTOMERS_AGAIN = 2;
export const BUYPIN_REFUSAL_PAUSE_MS = 30 * 60_000;
export const BUYPIN_REFUSAL_MAX_PAUSE_MS = 6 * 60 * 60_000;

export class BuypinRefusals {
  private readonly customers = new Set<string>();
  private pauses = 0;
  private untilMs = 0;

  /** BuyPin took an order and said so: whatever it answered before was not about us. */
  sold(): void {
    this.customers.clear();
    this.pauses = 0;
    this.untilMs = 0;
  }

  /**
   * One more purchase that did not work. The cause to tell the owner when it starts a pause, else
   * null. `keyRefused`: BuyPin's own 401 or 403.
   */
  failed(keyRefused: boolean, userId: string, nowMs: number): SupplierDownCause | null {
    this.customers.add(userId);
    const enough = this.pauses === 0 ? BUYPIN_FAILED_CUSTOMERS : BUYPIN_FAILED_CUSTOMERS_AGAIN;
    if (!keyRefused && this.customers.size < enough) return null;
    const ms = BUYPIN_REFUSAL_PAUSE_MS * 2 ** Math.min(this.pauses, 10);
    this.customers.clear();
    this.pauses += 1;
    this.untilMs = nowMs + Math.min(ms, BUYPIN_REFUSAL_MAX_PAUSE_MS);
    return keyRefused ? 'AUTH' : 'PURCHASE';
  }

  paused(nowMs: number): boolean {
    return nowMs < this.untilMs;
  }
}
