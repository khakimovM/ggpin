import { Inject, Injectable } from '@nestjs/common';
import type { AdminBannerDeleteResponse, AdminBannerResponse } from '@repo/shared';
import { afterField, type AdminAuditRow } from '../write/admin-write.repository';
import { bannerFromAudit } from './admin-banner.audit-view';
import { toAdminBanner } from './admin-banner.mapper';
import { AdminBannerRepository, type BannerStore } from './admin-banner.repository';

/**
 * The answer to a replayed banner write (docs/04 «Admin» — `Idempotency-Key`): the first call's
 * auditId with `applied: false`, nothing written. Create and edit answer the banner as it is NOW;
 * when it was deleted since, the banner as that write left it, rebuilt from its audit row (a
 * committed write never turns into a 4xx). A delete answers its id (the row is gone by design).
 * Every banner audit row targets the banner id, a create's too.
 */
@Injectable()
export class AdminBannerReplays {
  constructor(@Inject(AdminBannerRepository) private readonly repo: BannerStore) {}

  async answer(row: AdminAuditRow): Promise<AdminBannerResponse> {
    const db = this.repo.client();
    const current = await this.repo.find(db, row.targetId);
    if (current !== null) {
      return { banner: toAdminBanner(current), auditId: row.id, applied: false };
    }
    const sha256 = afterField(row, 'imageSha256');
    const mime = typeof sha256 === 'string' ? await this.repo.mediaMime(db, sha256) : null;
    return { banner: bannerFromAudit(row, mime), auditId: row.id, applied: false };
  }

  deleted(row: AdminAuditRow): Promise<AdminBannerDeleteResponse> {
    return Promise.resolve({ id: row.targetId, auditId: row.id, applied: false });
  }
}
