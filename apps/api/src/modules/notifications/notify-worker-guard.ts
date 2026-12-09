import { Inject, Injectable } from '@nestjs/common';
import {
  WORKER_AUDITED_ALERTS,
  workerAlertAuditId,
  workerAlertAuditOk,
  workerNoticeVerdict,
  workerRefFreshness,
  workerRefMatch,
  type NotifyJob,
} from '@repo/shared';
import { CLOCK, type Clock } from '../../common/clock/clock';
import { NotifyWorkerFactsRepository } from './notify-worker-facts.repository';

/** Why a job from a worker queue may not be rendered, or `ok`. */
export type WorkerJobVerdict =
  'ok' | 'bad-ref' | 'no-subject' | 'no-audit' | 'bad-notice' | 'stale-notice' | 'stale-ref';

/**
 * The verdicts that are a benign drop, not a refusal (CR #3, round 4): an event that is simply too
 * old by now (a reconciler race, a backlog after the api was down), warned and completed.
 */
export const STALE_VERDICTS: readonly WorkerJobVerdict[] = Object.freeze([
  'stale-notice',
  'stale-ref',
]);

/**
 * The row checks of an admitted job from a worker role's notify queue (P11-S6 round 3), after
 * the producer allowlist and the id check (notifyAdmission):
 * - L-1: the refId has its producer's exact shape (notify-worker-refs.ts), and the row it is about
 *   exists, so no made-up id reaches an owner text; a grouped `held` alert (K6) names a HELD
 *   reason (no row, nothing read) and an hour within HELD_HOUR_WINDOW;
 * - M-1r (round 4): a ref that names a clock period (an episode, the hour of a bank-feed alert)
 *   names the current one, the one before or the one after, checked before any read: an older one
 *   is `stale-ref`, one two or more periods ahead `bad-ref` (SA L-3, round 5); a reconcile* day is
 *   today in Tashkent ± 1, listenerDown's outage start within the last 7 days (round 5, item 7);
 * - L-2 (round 2): a worker adminAction / reviewResolved names an audit row it may speak about
 *   (notify-worker-audit.ts);
 * - L-2 (round 3): a worker customer notice is about a fresh row of the right kind
 *   (notify-worker-notices.ts).
 * A database error is thrown (NotifyWorker then delays the job without spending an attempt, CR #1,
 * round 4); a refusal or a stale job is a verdict.
 */
@Injectable()
export class WorkerNotifyGuard {
  constructor(
    private readonly facts: NotifyWorkerFactsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async check(job: NotifyJob): Promise<WorkerJobVerdict> {
    const ref = workerRefMatch(job);
    if (ref === null) return 'bad-ref';
    const nowMs = this.clock.now().getTime();
    const freshness = workerRefFreshness(ref, nowMs);
    // SA L-3 (round 5): no producer builds a future period, a Tashkent day beyond tomorrow or an
    // outage start in the future or over 7 days back (item 7); such a ref is forged, refused.
    if (freshness === 'bad') return 'bad-ref';
    if (freshness === 'stale') return 'stale-ref';
    if (job.kind !== 'OWNER_ALERT') {
      const facts =
        job.kind === 'TOPUP_CREDITED' || job.kind === 'TOPUP_LATE_CREDITED'
          ? await this.facts.payment(job.refId)
          : await this.facts.order(job.refId);
      if (facts === null) return 'no-subject';
      const notice = workerNoticeVerdict(job, facts, nowMs);
      if (notice === 'ok') return 'ok';
      return notice === 'stale' ? 'stale-notice' : 'bad-notice';
    }
    // K6 (CR delta, variant (a)): a grouped `held` alert names a hold reason, not a row: no read.
    // Its subject keeps it off the row-less hourly cap; the shape (six HELD reasons) and the hour
    // window (HELD_HOUR_WINDOW) bound it. It is rendered even when no order is HELD any more (the
    // count then says 0): dropping it would leave its job id in the 30-day dedupe, and a later hold
    // of the same reason and hour would then be silent.
    const rowSubject = ref.subject !== null && ref.subject.table !== 'heldOrders';
    if (rowSubject && !(await this.facts.exists(ref.subject.table, ref.subject.id))) {
      return 'no-subject';
    }
    if (!WORKER_AUDITED_ALERTS.includes(job.alert)) return 'ok';
    const auditId = workerAlertAuditId(job.alert, job.refId);
    const audit = auditId === null ? null : await this.facts.audit(auditId);
    return workerAlertAuditOk(job.alert, job.refId, audit, nowMs) ? 'ok' : 'no-audit';
  }
}
