// When the real Fragment adapter stops asking Fragment anything (phase 5 S8 round 2, CR #3 / SA
// M-3, SA L-3). The latch closes for the rest of the process (a restart after the fix opens it):
//
// - PAYMENT: one answer of a shape we do not know on the payment path (search again, init, link)
//   closes it at once: that path is where value is about to move.
// - PAYEE: a link whose payee is not in FRAGMENT_PAY_ADDRESSES closes it at once (the strongest
//   sign that Fragment changed, or that someone is in the middle).
// - LOOKUP: a recipient check reads what a customer typed, so one odd answer may be about that
//   one username. It only fails that check (UNAVAILABLE) and is counted; LOOKUP_SHAPE_LIMIT of
//   them within LOOKUP_SHAPE_WINDOW_MS close the latch.
//
// The owner hears `fragmentAdapterDown` once per cause and day (fragment-alerts.ts).

export type LatchCause = 'SHAPE' | 'PAYEE';

/** Unknown LOOKUP answers within the window that close the latch. */
export const LOOKUP_SHAPE_LIMIT = 5;
export const LOOKUP_SHAPE_WINDOW_MS = 10 * 60_000;

export class ShapeLatch {
  private cause: LatchCause | null = null;
  private lookupShapes: number[] = [];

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

  /** One unknown LOOKUP answer; true when it was the one that closed the latch. */
  lookupShape(): boolean {
    if (this.cause !== null) return false;
    const now = this.now();
    // A clock that stepped back keeps the old entries until it passes them again (never fewer).
    this.lookupShapes = this.lookupShapes.filter((at) => now - at < LOOKUP_SHAPE_WINDOW_MS);
    this.lookupShapes.push(now);
    if (this.lookupShapes.length < LOOKUP_SHAPE_LIMIT) return false;
    this.close('SHAPE');
    return true;
  }

  /** Unknown LOOKUP answers counted in the current window (for the log). */
  lookupShapesInWindow(): number {
    return this.lookupShapes.length;
  }
}
