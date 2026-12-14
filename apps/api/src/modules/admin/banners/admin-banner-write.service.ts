import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@repo/db';
import {
  BANNER_MAX_COUNT,
  type AdminBannerBody,
  type AdminBannerDeleteResponse,
  type AdminBannerFieldErrorCode,
  type AdminBannerResponse,
} from '@repo/shared';
import { checkedReason, validationError } from '../../../common/admin/admin-input';
import { runActorTransaction } from '../../../common/admin/admin-transaction';
import { checkedAuditActor, type AdminActor } from '../../../common/admin/audit-actor';
import { confirmActorInTx, type ActorAfter } from '../../../common/admin/audit-actor.check';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import type { Db } from '../../../infra/prisma/db';
import { AdminBannerReadService } from './admin-banner-read.service';
import { auditBanner, bannerChanged, bannerData, storedBanner } from './admin-banner.mapper';
import { AdminBannerRepository, type BannerStore } from './admin-banner.repository';

type Audit = (
  action: string,
  targetId: string,
  before: Prisma.InputJsonObject,
  after: Prisma.InputJsonObject,
) => Promise<void>;

/** `400 VALIDATION_ERROR` + `fields[{ path, code }]` (the admin write runner maps it). */
function bannerError(path: string, code: AdminBannerFieldErrorCode): AppError {
  return validationError(path, code);
}

/**
 * The OWNER's store banner writes (docs/04 «Bannerlar»). Each is ONE transaction on
 * AdminWriteRunner's key: the acting admin re-read (`confirmActorInTx`), the row locked (a create:
 * the create lock, for the count), the rules on the locked state, the write and its AuditLog row
 * (BANNER_CREATE / _UPDATE / _DELETE, `targetType: "Banner"`, the id the key's). An edit that
 * changes nothing writes nothing (`auditId: null`, `applied: false`). Nothing moves money and
 * nothing runs after the commit: the store sees it within ~2 minutes (HTTP cache 60 s + web staleTime 60 s).
 */
@Injectable()
export class AdminBannerWriteService {
  constructor(
    @Inject(AdminBannerRepository) private readonly repo: BannerStore,
    private readonly reads: AdminBannerReadService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  create(actor: AdminActor, body: AdminBannerBody): Promise<AdminBannerResponse> {
    return this.write(actor, body.reason, async (tx, audit) => {
      await this.repo.lockCreates(tx);
      if ((await this.repo.count(tx)) >= BANNER_MAX_COUNT) {
        throw bannerError('banner', 'BANNER_LIMIT');
      }
      await this.checkMedia(tx, body.imageSha256);
      const data = bannerData(body);
      const id = await this.repo.create(tx, data);
      await audit('BANNER_CREATE', id, {}, { bannerId: id, ...auditBanner(data) });
      return { banner: await this.reads.view(tx, id), ...applied(actor, true) };
    });
  }

  /** The whole banner replaced; the same body again is a no-op. */
  update(actor: AdminActor, id: string, body: AdminBannerBody): Promise<AdminBannerResponse> {
    return this.write(actor, body.reason, async (tx, audit) => {
      const row = await this.lockRow(tx, id);
      const before = storedBanner(row);
      const next = bannerData(body);
      const changed = bannerChanged(before, next);
      if (changed) {
        if (next.imageSha256 !== before.imageSha256) await this.checkMedia(tx, next.imageSha256);
        await this.repo.update(tx, id, next);
        await audit('BANNER_UPDATE', id, auditBanner(before), auditBanner(next));
      }
      return { banner: await this.reads.view(tx, id), ...applied(actor, changed) };
    });
  }

  /** The row goes; its audit row keeps the whole banner as `before`. */
  delete(
    actor: AdminActor,
    id: string,
    reason: string | undefined,
  ): Promise<AdminBannerDeleteResponse> {
    return this.write(actor, reason, async (tx, audit) => {
      const row = await this.lockRow(tx, id);
      await this.repo.delete(tx, id);
      await audit('BANNER_DELETE', id, auditBanner(storedBanner(row)), {});
      return { id, ...applied(actor, true) };
    });
  }

  private async lockRow(tx: Db, id: string) {
    if (!(await this.repo.lock(tx, id))) throw new AppError('NOT_FOUND');
    const row = await this.repo.find(tx, id);
    if (row === null) throw new AppError('NOT_FOUND');
    return row;
  }

  private async checkMedia(tx: Db, sha256: string | null): Promise<void> {
    if (sha256 !== null && !(await this.repo.mediaExists(tx, sha256))) {
      throw bannerError('imageSha256', 'MEDIA_NOT_FOUND');
    }
  }

  private write<R>(
    actor: AdminActor,
    reason: string | undefined,
    work: (tx: Db, audit: Audit) => Promise<R>,
  ): Promise<R> {
    const checked = checkedAuditActor(actor);
    const why = reason === undefined ? undefined : checkedReason(reason);
    const now = this.clock.now();
    return runActorTransaction(this.repo, checked, async (tx) => {
      const who: ActorAfter = await confirmActorInTx(tx, checked, now);
      const audit: Audit = (action, targetId, before, after) =>
        this.repo.createAudit(tx, {
          id: actor.request.auditId,
          actorId: actor.adminId,
          ip: actor.ip,
          action,
          targetId,
          before,
          after: { ...after, ...who },
          reason: why,
        });
      return work(tx, audit);
    });
  }
}

function applied(
  actor: AdminActor,
  changed: boolean,
): { auditId: string | null; applied: boolean } {
  return changed
    ? { auditId: actor.request.auditId, applied: true }
    : { auditId: null, applied: false };
}
