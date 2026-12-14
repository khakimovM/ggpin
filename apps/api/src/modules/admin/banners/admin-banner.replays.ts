import { Injectable } from '@nestjs/common';
import type { AdminBannerDeleteResponse, AdminBannerResponse } from '@repo/shared';
import type { AdminAuditRow } from '../write/admin-write.repository';
import { AdminBannerReadService } from './admin-banner-read.service';
import { AdminBannerRepository } from './admin-banner.repository';

/**
 * The answer to a replayed banner write (docs/04 «Admin» — `Idempotency-Key`): the first call's
 * auditId with `applied: false`, nothing written. Create and edit answer the banner as it is NOW
 * (404 when it was deleted since); a delete answers its id (the row is gone by design). Every
 * banner audit row targets the banner id, a create's too.
 */
@Injectable()
export class AdminBannerReplays {
  constructor(
    private readonly reads: AdminBannerReadService,
    private readonly repo: AdminBannerRepository,
  ) {}

  async answer(row: AdminAuditRow): Promise<AdminBannerResponse> {
    const banner = await this.reads.view(this.repo.client(), row.targetId);
    return { banner, auditId: row.id, applied: false };
  }

  deleted(row: AdminAuditRow): Promise<AdminBannerDeleteResponse> {
    return Promise.resolve({ id: row.targetId, auditId: row.id, applied: false });
  }
}
