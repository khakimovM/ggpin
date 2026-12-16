import { Injectable, type OnModuleDestroy } from '@nestjs/common';

// Who may run at the same time in the one `fulfill-order` consumer (D-108, audit Y-3). A game order
// holds its run for as long as its supplier takes to answer (up to a minute); Stars and Premium must
// not stand behind it. So the consumer has two slots and this class decides what may fill them:
//
// - PAYOUT: every order paid from the TON wallet, and Stars and Premium whoever sells them. One at a
//   time, in the order they came, exactly as with one slot: there is one hot wallet (and its own
//   Redis lock in the TON module, which this does not replace). A PAYOUT order that came second
//   waits INSIDE its slot, so its turn is never lost.
// - SUPPLIER: everything else (games). One at a time, and a second one never waits inside: its job
//   is delayed, so it can never take the slot a PAYOUT order needs.
//
// So the slots are not reserved one per lane. A game order never keeps Stars waiting; the other way
// round it does happen: two PAYOUT orders (one running, one waiting) fill both slots, and the games
// wait until one of them ends. Chosen on purpose: the Stars buyer is the one who must not wait.
//
// A stopping process starts nothing new: `Worker.close()` waits for every ACTIVE job, also for one
// that still waits here, and it would begin a TON payment seconds before the container is killed.
// From `onModuleDestroy` (Nest calls it before the workers are closed, bull-workers-shutdown.ts) a
// run that has not begun gets null, and its job is delayed for the next process: no attempt is used.

export type FulfillLane = 'PAYOUT' | 'SUPPLIER';

/** Slots of the consumer: one PAYOUT run and one SUPPLIER run may go side by side. */
export const FULFILL_ORDER_CONCURRENCY = 2;
/** A run that may not begin now (a game order met another one, a stopping process): look again after this. */
export const LANE_BUSY_WAIT_MS = 3_000;

@Injectable()
export class FulfillLanes implements OnModuleDestroy {
  private payouts: Promise<void> = Promise.resolve();
  private supplierBusy = false;
  private stopping = false;

  /** From now on no run begins; those that run go on to their end. */
  onModuleDestroy(): void {
    this.stopping = true;
  }

  /** Runs after every PAYOUT run that was here before it. Null, and nothing ran: we are stopping. */
  async payout<T>(run: () => Promise<T>): Promise<T | null> {
    const before = this.payouts;
    let done: () => void = () => undefined;
    this.payouts = new Promise((resolve) => (done = resolve));
    await before;
    try {
      return this.stopping ? null : await run();
    } finally {
      done();
    }
  }

  /** Null, and nothing ran: another supplier order is in the lane, or we are stopping. */
  async supplier<T>(run: () => Promise<T>): Promise<T | null> {
    if (this.supplierBusy || this.stopping) return null;
    this.supplierBusy = true;
    try {
      return await run();
    } finally {
      this.supplierBusy = false;
    }
  }
}
