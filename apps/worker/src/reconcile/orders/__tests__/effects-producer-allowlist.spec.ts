import { effectsOf, workerMayNotify, type NotifyJob, type OrderEffectsFacts } from '@repo/shared';
import { heldExpiredEffects } from '../held-sweep.step';

// P11-S6 CR #2: the effect plans the fulfillment role queues on notify-fulfillment are typed as
// the wide NotifyJob, so the compiler cannot hold them to the role's allowlist. This walks every
// branch of `effectsOf` (the audit-effects sweep and the review resolver) and the held sweep's
// refund effects: each job must be one the api renders from that queue, or it would be dropped
// as `not-allowed` and the owner or the customer never told.
const ORDER = 'cmorderallow1';
const AUDIT = 'cmauditallow1';
const TRANSFER = 'cmtransferallow1';

function reviewFacts(): OrderEffectsFacts[] {
  const out: OrderEffectsFacts[] = [];
  for (const delivered of [true, false]) {
    for (const refunded of [true, false]) {
      for (const compromisedTransferId of [TRANSFER, null]) {
        for (const byOperator of [true, false]) {
          out.push({
            kind: 'REVIEW_RESOLVED',
            orderId: ORDER,
            auditId: AUDIT,
            userId: 'cmuserallow1',
            delivered,
            refunded,
            compromisedTransferId,
            byOperator,
          });
        }
      }
    }
  }
  return out;
}

const ALL_FACTS: readonly OrderEffectsFacts[] = [
  ...reviewFacts(),
  ...[true, false].flatMap((requeue) =>
    [true, false].map((byOperator): OrderEffectsFacts => ({
      kind: 'RELEASED',
      orderId: ORDER,
      auditId: AUDIT,
      requeue,
      byOperator,
    })),
  ),
  { kind: 'ADMIN_ACTION', auditId: AUDIT, byOperator: true },
  { kind: 'ADMIN_ACTION', auditId: AUDIT, byOperator: false },
];

const label = (job: NotifyJob): string =>
  job.kind === 'OWNER_ALERT' ? `OWNER_ALERT/${job.alert}` : job.kind;

describe('fulfillment effect plans stay inside the notify-fulfillment allowlist', () => {
  it('every job of every effectsOf branch is allowed', () => {
    const seen = new Set<string>();
    for (const facts of ALL_FACTS) {
      for (const job of effectsOf(facts).notifyJobs) {
        seen.add(label(job));
        expect({ job: label(job), allowed: workerMayNotify('fulfillment', job) }).toEqual({
          job: label(job),
          allowed: true,
        });
      }
    }
    // The walk really reached every job effectsOf can plan.
    expect([...seen].sort()).toEqual(
      [
        'ORDER_DELIVERED',
        'ORDER_REFUNDED',
        'OWNER_ALERT/adminAction',
        'OWNER_ALERT/reviewResolved',
        'OWNER_ALERT/tonWalletCompromised',
      ].sort(),
    );
  });

  it('the held sweep refund effects are allowed', () => {
    const jobs = heldExpiredEffects(ORDER, 'cmuserallow1').notifyJobs;
    expect(jobs.map(label)).toEqual(['ORDER_REFUNDED', 'OWNER_ALERT/heldExpiredRefunded']);
    for (const job of jobs) expect(workerMayNotify('fulfillment', job)).toBe(true);
  });

  it('the same jobs are refused from the bankfeed queue (the check is per role)', () => {
    for (const facts of ALL_FACTS) {
      for (const job of effectsOf(facts).notifyJobs) {
        expect(workerMayNotify('bankfeed', job)).toBe(false);
      }
    }
  });
});
