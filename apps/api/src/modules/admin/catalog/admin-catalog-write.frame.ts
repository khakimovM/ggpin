import { checkedReason } from '../../../common/admin/admin-input';
import { runActorTransaction } from '../../../common/admin/admin-transaction';
import { checkedAuditActor, type AdminActor } from '../../../common/admin/audit-actor';
import { confirmActorInTx, type ActorAfter } from '../../../common/admin/audit-actor.check';
import type { Clock } from '../../../common/clock/clock';
import type { Db } from '../../../infra/prisma/db';
import type { ReviewEffects } from '../../payments/review-effects';
import type { AuditWriter } from './admin-catalog-write.diff';
import type { CatalogWriteStore } from './admin-catalog-write.repository';
import { raisesAlert } from './admin-catalog-write.rules';

/** The owners' alert after a commit (`ReviewEffects.adminAction` never throws). */
export type CatalogAlerts = Pick<ReviewEffects, 'adminAction'>;

export interface CatalogWriteFrame {
  readonly repo: Pick<CatalogWriteStore, 'transaction' | 'createAudit'>;
  readonly alerts: CatalogAlerts;
  readonly clock: Clock;
}

/**
 * The frame of every catalog write: one transaction, the acting admin re-read first, then the
 * work; `audit` writes the one row. After the commit, an audited price or availability change
 * raises the owners' alert (once per action, however many packages it touched).
 */
export async function runCatalogWrite<R>(
  frame: CatalogWriteFrame,
  actor: AdminActor,
  reason: string | undefined,
  work: (tx: Db, audit: AuditWriter) => Promise<R>,
): Promise<R> {
  const { repo, alerts, clock } = frame;
  const checked = checkedAuditActor(actor);
  const why = reason === undefined ? undefined : checkedReason(reason);
  const now = clock.now();
  const done = await runActorTransaction(repo, checked, async (tx) => {
    // Per attempt: only an audit row written in the committed transaction raises the alert.
    const raised = { alert: false };
    const who: ActorAfter = await confirmActorInTx(tx, checked, now);
    const audit: AuditWriter = (diff, target, coded = false) => {
      raised.alert = raisesAlert(diff, coded);
      return repo.createAudit(tx, {
        id: actor.request.auditId,
        actorId: actor.adminId,
        ip: actor.ip,
        ...target,
        before: diff.before,
        after: { ...diff.after, ...who },
        reason: why,
      });
    };
    const result = await work(tx, audit);
    return { result, alert: raised.alert };
  });
  if (done.alert) await alerts.adminAction(actor.request.auditId);
  return done.result;
}
