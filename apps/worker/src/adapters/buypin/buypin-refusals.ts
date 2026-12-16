import type { SupplierDownCause } from '@repo/shared';
import type { BuypinErrorCode } from './buypin-error';

// BuyPin keeps refusing to sell (audit M-2): the account may look healthy in `GET /me` while every
// purchase is turned down (an IP list, a blocked shop, a pack rule we do not know). Each refusal costs
// one paid order its only purchase and leaves it to a person, so after a few of them nothing more is
// sent for a while. The pause makes the adapter DOWN: nobody can start a new sale, an order that is
// already paid is held as NO_ADAPTER and released by the reconciler when the pause is over.
//
// A refused key (401, 403) is enough at once; any other refusal may be about one pack, so it takes
// several in a row. Only a purchase that worked ends the row: when the pause is over ONE order tries,
// and one more refusal starts a longer pause. In memory: a restarted worker finds out again.

export const BUYPIN_REFUSALS_IN_A_ROW = 3;
export const BUYPIN_REFUSAL_PAUSE_MS = 30 * 60_000;
export const BUYPIN_REFUSAL_MAX_PAUSE_MS = 6 * 60 * 60_000;

export class BuypinRefusals {
  private row = 0;
  private pauses = 0;
  private untilMs = 0;

  /** BuyPin took an order: whatever it refused before was not about us. */
  sold(): void {
    this.row = 0;
    this.pauses = 0;
    this.untilMs = 0;
  }

  /** One more refusal. The cause to tell the owner when it starts a pause, else null. */
  refused(code: BuypinErrorCode, nowMs: number): SupplierDownCause | null {
    const key = code === 'AUTH';
    this.row = Math.max(this.row + 1, key ? BUYPIN_REFUSALS_IN_A_ROW : 0);
    if (this.row < BUYPIN_REFUSALS_IN_A_ROW) return null;
    const ms = BUYPIN_REFUSAL_PAUSE_MS * 2 ** Math.min(this.pauses, 10);
    this.pauses += 1;
    this.untilMs = nowMs + Math.min(ms, BUYPIN_REFUSAL_MAX_PAUSE_MS);
    return key ? 'AUTH' : 'PURCHASE';
  }

  paused(nowMs: number): boolean {
    return nowMs < this.untilMs;
  }
}
