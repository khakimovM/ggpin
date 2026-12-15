import { Get, Param } from '@nestjs/common';
import type { AdminBanner } from '@repo/shared';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import { adminResourceId } from '../read/admin-read-view';
import { AdminBannerReadService } from './admin-banner-read.service';

// `GET /api/v1/admin/banners*` (docs/04 «Bannerlar»): every admin role (`banners.read`).
@AdminController('banners')
export class AdminBannerController {
  constructor(private readonly banners: AdminBannerReadService) {}

  /** Not paginated: there are at most BANNER_MAX_COUNT (20) banners. */
  @AdminAction('banners.read')
  @Get()
  list(): Promise<AdminBanner[]> {
    return this.banners.list();
  }

  @AdminAction('banners.read')
  @Get(':id')
  detail(@Param('id') id: string): Promise<AdminBanner> {
    return this.banners.detail(adminResourceId(id));
  }
}
