import { Get, Param, Query } from '@nestjs/common';
import type {
  AdminBroadcast,
  AdminBroadcastAudienceResponse,
  AdminBroadcastRow,
} from '@repo/shared';
import type { WithMeta } from '../../../common/http/with-meta';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import { adminResourceId } from '../read/admin-read-view';
import { AdminBroadcastReadService } from './admin-broadcast-read.service';
import { AdminBroadcastAudienceQueryDto, AdminBroadcastListQueryDto } from './admin-broadcast.dto';

// `GET /api/v1/admin/broadcasts*` (docs/04 «Rassilka»): every admin role (`broadcasts.read`).
@AdminController('broadcasts')
export class AdminBroadcastController {
  constructor(private readonly broadcasts: AdminBroadcastReadService) {}

  @AdminAction('broadcasts.read')
  @Get()
  list(
    @Query() query: AdminBroadcastListQueryDto,
  ): Promise<WithMeta<readonly AdminBroadcastRow[]>> {
    return this.broadcasts.list(query);
  }

  /** How many users an audience reaches now (opted out, blocked and bot-blocked excluded). */
  @AdminAction('broadcasts.read')
  @Get('audience')
  audience(
    @Query() query: AdminBroadcastAudienceQueryDto,
  ): Promise<AdminBroadcastAudienceResponse> {
    return this.broadcasts.audience(query.audience);
  }

  @AdminAction('broadcasts.read')
  @Get(':id')
  detail(@Param('id') id: string): Promise<AdminBroadcast> {
    return this.broadcasts.detail(adminResourceId(id));
  }
}
