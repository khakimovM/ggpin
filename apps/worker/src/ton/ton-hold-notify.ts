import type { Logger } from '@nestjs/common';
import type { OrderStatusReason } from '@repo/shared';
import { heldAtOrNow } from './held-at';
import { earlierPayoutNotice, heldNotices, type TonNotice } from './ton-notices';
import type { TonPayRequest, TonStopReason } from './ton-payout';
import type { TonHold } from './ton-hold-of';
import { compromisedNotices, type OpenIncident } from './ton-wallet-compromise';

// The notices of a TON payout that signed nothing (TonSenderService.stopped / afterHold), read with
// the hold's own time (K6: the grouped `held` / `tonDailyLimit` ids carry the hour / day of the
// HELD event, so a replay or the reconciler's resend repeats them). Kept apart from the sender so
// it stays one readable file (split at 300 lines after the K6 + K8 merge).

/** The reads these notices need (TonTransferRepository). */
export interface HoldNoticeSource {
  /** The order's latest HELD event, epoch ms. */
  heldAtMs(orderId: string): Promise<number>;
  tonHoldOf(orderId: string): Promise<TonHold | null>;
  earlierLivePayout(orderId: string, attemptId: string): Promise<string | null>;
  /** K8: the oldest open SENT_ELSEWHERE incident for this wallet (ton-wallet-compromise.ts). */
  openCompromise(walletAddress: string): Promise<OpenIncident | null>;
}

/** The hold's notices (K6 grouped ids); a failed time read falls back to now (heldAtOrNow). */
export async function heldNoticesOf(
  source: Pick<HoldNoticeSource, 'heldAtMs'>,
  orderId: string,
  reason: OrderStatusReason,
): Promise<TonNotice[]> {
  return heldNotices(orderId, reason, await heldAtOrNow(() => source.heldAtMs(orderId)));
}

/** K8: an order held by an open SENT_ELSEWHERE incident: the hold's notices + the critical alert. */
export async function compromisedNoticesOf(
  source: Pick<HoldNoticeSource, 'heldAtMs'>,
  orderId: string,
  attemptId: string,
  transferId: string | null,
): Promise<TonNotice[]> {
  const heldAtMs = await heldAtOrNow(() => source.heldAtMs(orderId));
  return compromisedNotices(orderId, attemptId, transferId, heldAtMs);
}

/**
 * Nothing to do for this job. When the order is HELD for a TON reason, this is the replay of the
 * job that held it (its notices may never have reached the queue): they are sent again. Their
 * job ids are stable, so nobody hears twice (rules/45: a hold is never silent). A
 * WALLET_COMPROMISED hold (K8, CR m2) re-sends the critical `tonWalletCompromised` too, for the
 * held attempt and the incident still open for this wallet (`walletAddress`, raw); none open any
 * more (the owner rotated meanwhile): the hold's notices only.
 */
export async function stopNotices(
  source: HoldNoticeSource,
  logger: Pick<Logger, 'error'>,
  request: Pick<TonPayRequest, 'orderId' | 'attemptId'>,
  reason: TonStopReason,
  walletAddress: string,
): Promise<TonNotice[]> {
  const { orderId, attemptId } = request;
  if (reason === 'EARLIER_PAYOUT_LIVE') {
    // S9f audit M-1: never a second payment beside one the chain may have taken.
    const earlier = await source.earlierLivePayout(orderId, attemptId);
    logger.error(`order ${orderId}: nothing signed, transfer ${earlier ?? '?'} may be paid`);
    return earlier === null ? [] : [earlierPayoutNotice(earlier, attemptId)];
  }
  if (reason === 'ORDER_NOT_PROCESSING') {
    const held = await source.tonHoldOf(orderId);
    if (held === null) return [];
    if (held.error === 'WALLET_COMPROMISED') {
      const open = await source.openCompromise(walletAddress);
      if (open !== null) {
        return compromisedNoticesOf(source, orderId, held.attemptId, open.transferId);
      }
    }
    return heldNoticesOf(source, orderId, held.reason);
  }
  return [];
}
