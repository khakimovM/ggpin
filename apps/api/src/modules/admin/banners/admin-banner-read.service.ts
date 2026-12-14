import { Inject, Injectable } from '@nestjs/common';
import type { AdminBanner } from '@repo/shared';
import { AppError } from '../../../common/exceptions/app-error';
import type { Db } from '../../../infra/prisma/db';
import { toAdminBanner } from './admin-banner.mapper';
import { AdminBannerRepository, type BannerStore } from './admin-banner.repository';

/**
 * The reads of the store banners (docs/04 «Bannerlar», `banners.read`: every admin role) and the
 * one view every write answers with (read inside the write's transaction).
 */
@Injectable()
export class AdminBannerReadService {
  constructor(@Inject(AdminBannerRepository) private readonly repo: BannerStore) {}

  /** Every banner, active or not, in the store's order (at most BANNER_MAX_COUNT). */
  async list(): Promise<AdminBanner[]> {
    const rows = await this.repo.list(this.repo.client());
    return rows.map(toAdminBanner);
  }

  detail(id: string): Promise<AdminBanner> {
    return this.view(this.repo.client(), id);
  }

  /** One banner as the panel shows it; unknown id -> 404. */
  async view(db: Db, id: string): Promise<AdminBanner> {
    const row = await this.repo.find(db, id);
    if (row === null) throw new AppError('NOT_FOUND');
    return toAdminBanner(row);
  }
}
