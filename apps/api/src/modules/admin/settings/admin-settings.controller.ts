import { Get, Query } from '@nestjs/common';
import type { AdminFxGuardResponse, AdminFxRate, AdminSettingsResponse } from '@repo/shared';
import type { WithMeta } from '../../../common/http/with-meta';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import { AdminFxHistoryQueryDto } from '../read/admin-read.dto';
import { AdminFxGuardService } from './admin-fx-guard.service';
import { AdminSettingsService } from './admin-settings.service';

// `GET /api/v1/admin/settings`, `/admin/fx/history` and `/admin/fx/guard` (`settings.read`: OWNER
// and OPERATOR). The writes are in admin-fx-write.controller.ts.
@AdminController('')
export class AdminSettingsController {
  constructor(
    private readonly settings: AdminSettingsService,
    private readonly guards: AdminFxGuardService,
  ) {}

  @AdminAction('settings.read')
  @Get('settings')
  list(): AdminSettingsResponse {
    return this.settings.settings();
  }

  @AdminAction('settings.read')
  @Get('fx/history')
  fxHistory(@Query() query: AdminFxHistoryQueryDto): Promise<WithMeta<readonly AdminFxRate[]>> {
    return this.settings.fxHistory(query);
  }

  @AdminAction('settings.read')
  @Get('fx/guard')
  fxGuard(): Promise<AdminFxGuardResponse> {
    return this.guards.guard();
  }
}
