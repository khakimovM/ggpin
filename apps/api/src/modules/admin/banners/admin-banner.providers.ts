import type { Provider, Type } from '@nestjs/common';
import { AdminBannerReadService } from './admin-banner-read.service';
import { AdminBannerWriteController } from './admin-banner-write.controller';
import { AdminBannerWriteService } from './admin-banner-write.service';
import { AdminBannerController } from './admin-banner.controller';
import { AdminBannerReplays } from './admin-banner.replays';
import { AdminBannerRepository } from './admin-banner.repository';

// Store banners (docs/04 «Bannerlar»): the reads for every role, the writes for the OWNER.
export const ADMIN_BANNER_CONTROLLERS: Type[] = [AdminBannerController, AdminBannerWriteController];

export const ADMIN_BANNER_PROVIDERS: Provider[] = [
  AdminBannerRepository,
  AdminBannerReadService,
  AdminBannerWriteService,
  AdminBannerReplays,
];
