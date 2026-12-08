// When the real Fragment adapter stops asking Fragment anything (phase 5 S8 round 2, CR #3 / SA
// M-3, SA L-3). The latch closes for the rest of the process (a restart after the fix opens it):
//
// - PAYMENT: one answer of a shape we do not know on the payment path's init or link closes it
//   at once: that path is where value is about to move. The search again on the payment path does
//   NOT (stage 2 fix, SA M-1): it reads what a customer typed, so it holds only that order.
// - PAYEE: a link whose payee is not in FRAGMENT_PAY_ADDRESSES, or is the recorded payee of the
//   other product (D-89 SA L-3, fragment-payees.ts), closes it at once (the strongest sign that
//   Fragment changed, or that someone is in the middle).
// - LOOKUP: a recipient check reads what a customer typed, so one odd answer may be about that
//   one username. It only fails that check (UNAVAILABLE) and is counted per DISTINCT username
//   (hashed) in LOOKUP_SHAPE_WINDOW_MS for the log; since stage 2 (SA M-1 / CR #2) it never closes
//   the latch: the lookup has no user id, so any count could be reached by one customer typing odd
//   usernames. A Fragment change of the search answer is caught where money moves (init, link).
//
// The owner hears `fragmentAdapterDown` once per cause and day (fragment-alerts.ts).

/**
 * Why the adapter is DOWN for the process. CONFIG (stage 2) is not a latch: the live adapter is
 * built DOWN (fragment-live.ts liveHotWalletRaw) and the owner hears it with the same alert.
 */
export type LatchCause = 'SHAPE' | 'PAYEE' | 'CONFIG';

/** Distinct usernames with an unknown LOOKUP answer in the window from which the log is an error. */
export const LOOKUP_SHAPE_LIMIT = 5;
export const LOOKUP_SHAPE_WINDOW_MS = 10 * 60_000;

export class ShapeLatch {
  private cause: LatchCause | null = null;
  private lookupShapes = new Map<string, number>();

  constructor(
    private readonly now: () => number,
    private readonly onClose: (cause: LatchCause) => void,
  ) {}

  get closed(): boolean {
    return this.cause !== null;
  }

  /** Closes the latch (once: a second cause changes nothing and is not reported again). */
  close(cause: LatchCause): void {
    if (this.cause !== null) return;
    this.cause = cause;
    this.onClose(cause);
  }

  /**
   * One unknown LOOKUP answer for `key` (a hash of the username, never the username): the number of
   * distinct keys in the window. It never closes the latch (stage 2 fix, SA M-1).
   */
  lookupShape(key: string): number {
    const now = this.now();
    // A clock that stepped back keeps the old entries until it passes them again (never fewer).
    for (const [k, at] of this.lookupShapes) {
      if (now - at >= LOOKUP_SHAPE_WINDOW_MS) this.lookupShapes.delete(k);
    }
    this.lookupShapes.set(key, now);
    return this.lookupShapes.size;
  }
}

/** Unknown `{"error"}` answers on init/link, for different CUSTOMERS in a row, that latch. */
export const DENIAL_STREAK_LIMIT = 3;

/**
 * Owner decision 2 (2026-11-30): a well-formed `{"error": "<unknown text>"}` on init or link (e.g.
 * "Access denied") holds THAT order before any value moves; the adapter keeps working. When
 * DENIAL_STREAK_LIMIT different CUSTOMERS are denied in a row (no READY prepare in between; owner
 * 2026-12-03, SA M-3: «turli foydalanuvchilar»), the cause is not one customer but Fragment or our
 * session: the caller closes the latch (cause SHAPE, the existing `fragmentAdapterDown`). Many
 * orders of ONE customer count once, so no customer can switch Fragment off for everyone.
 */
export class DenialStreak {
  private readonly users = new Set<string>();

  /** One denied order of `userId`; true when the streak reached the limit. */
  deny(userId: string): boolean {
    this.users.add(userId);
    return this.users.size >= DENIAL_STREAK_LIMIT;
  }

  /** A prepare that reached READY: Fragment answers normally again. */
  reset(): void {
    this.users.clear();
  }

  get size(): number {
    return this.users.size;
  }
}
