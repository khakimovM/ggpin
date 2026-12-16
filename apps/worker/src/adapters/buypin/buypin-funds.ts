// Is our prepaid balance at BuyPin enough for one more purchase (D-108 (7))? A purchase over it is
// refused, and an order has only one purchase in its life: it would wait for a person although a
// top-up of the balance was all it needed. So the balance is compared BEFORE the attempt is committed.
//
// The balance is the one of the newest look at the account, less every purchase that this process
// sent since and that the look may not have seen yet. Counting one twice for a few minutes only makes
// an order wait; counting it never would send one the balance does not cover.

interface Spending {
  readonly costMicroUsdt: bigint;
  /** When its answer came; null: still on its way. */
  endedAtMs: number | null;
}

export class BuypinFunds {
  private balance: bigint | null = null;
  private spendings: readonly Spending[] = [];

  /** Whether any look has read a balance yet. */
  get known(): boolean {
    return this.balance !== null;
  }

  /** A look that was started at `startedAtMs` read this balance. */
  seen(balanceMicroUsdt: bigint, startedAtMs: number): void {
    this.balance = balanceMicroUsdt;
    this.spendings = this.spendings.filter(
      ({ endedAtMs }) => endedAtMs === null || endedAtMs >= startedAtMs,
    );
  }

  /** False also while no balance is known. */
  covers(costMicroUsdt: bigint): boolean {
    if (this.balance === null) return false;
    const spent = this.spendings.reduce((sum, { costMicroUsdt: cost }) => sum + cost, 0n);
    return this.balance - spent >= costMicroUsdt;
  }

  /** A purchase is about to leave. The returned function tells how it ended. */
  spending(costMicroUsdt: bigint): (end: 'CHARGED' | 'REFUSED', nowMs: number) => void {
    const one: Spending = { costMicroUsdt, endedAtMs: null };
    this.spendings = [...this.spendings, one];
    return (end, nowMs) => {
      one.endedAtMs = nowMs;
      if (end === 'REFUSED') this.spendings = this.spendings.filter((other) => other !== one);
    };
  }
}
