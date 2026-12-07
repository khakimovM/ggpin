import { Get, Param, Query } from '@nestjs/common';
import type {
  AdminOrderDetailResponse,
  AdminOrderRow,
  AdminReviewQueueResponse,
} from '@repo/shared';
import type { WithMeta } from '../../../common/http/with-meta';
import { AdminAction } from '../common/admin-action.decorator';
import { AdminController } from '../common/admin-controller.decorator';
import type { AdminPrincipal } from '../common/admin-request';
import { CurrentAdmin } from '../common/current-admin.decorator';
import { AdminOrderListQueryDto, AdminReviewQueueQueryDto } from '../read/admin-read.dto';
import { adminReadView, adminResourceId } from '../read/admin-read-view';
import { AdminOrdersReadService } from './admin-orders-read.service';

type Page<T> = Promise<WithMeta<readonly T[]>>;

// `GET /api/v1/admin/orders*` (docs/04 «Admin → Buyurtmalar»): every role reads; SUPPORT gets
// `null` for cost and profit (D-78 (10)). `review-queue` is declared before `:id`, and a malformed
// id is the same 404 as an unknown one. The write routes (retry, notes, cancel, ...) are S10d-g.
@AdminController('orders')
export class AdminOrdersController {
  constructor(private readonly orders: AdminOrdersReadService) {}

  @AdminAction('orders.read')
  @Get()
  list(
    @CurrentAdmin() principal: AdminPrincipal,
    @Query() query: AdminOrderListQueryDto,
  ): Page<AdminOrderRow> {
    return this.orders.list(query, adminReadView(principal.admin.role));
  }

  @AdminAction('orders.read')
  @Get('review-queue')
  reviewQueue(
    @CurrentAdmin() principal: AdminPrincipal,
    @Query() query: AdminReviewQueueQueryDto,
  ): Page<AdminReviewQueueResponse[number]> {
    return this.orders.reviewQueue(query, adminReadView(principal.admin.role));
  }

  @AdminAction('orders.read')
  @Get(':id')
  detail(
    @CurrentAdmin() principal: AdminPrincipal,
    @Param('id') id: string,
  ): Promise<AdminOrderDetailResponse> {
    return this.orders.detail(adminResourceId(id), adminReadView(principal.admin.role));
  }
}
