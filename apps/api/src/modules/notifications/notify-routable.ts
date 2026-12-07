// Which notify kinds the consumer routes today (split from notify.consumer.ts at the phase 9
// merge, file size). Phase 10: the promo shape exists (shared notify.ts) before every renderer.
import { PROMO_NOTIFY_KINDS, type NotifyJob, type PromoNotifyKind } from '@repo/shared';

// The promo shape is one object with an enum kind (shared notify.ts): narrowed by hand here.
type PromoJob = Extract<NotifyJob, { kind: PromoNotifyKind }>;
export type ReferralJob = PromoJob & { readonly kind: 'REFERRAL_BONUS' };
export type RoutedJob = Exclude<NotifyJob, PromoJob> | ReferralJob;

/** BONUS_REDEEMED gets its renderer with the bonus codes (phase 10 S7); everything else is routed. */
export function routable(job: NotifyJob): RoutedJob | null {
  if (!isPromoJob(job)) return job;
  return job.kind === 'REFERRAL_BONUS' ? { kind: 'REFERRAL_BONUS', refId: job.refId } : null;
}

function isPromoJob(job: NotifyJob): job is PromoJob {
  return PROMO_NOTIFY_KINDS.some((kind) => kind === job.kind);
}
