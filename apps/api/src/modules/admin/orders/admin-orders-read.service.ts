import { Inject, Injectable } from '@nestjs/common';
import type {
  AdminNote,
  AdminOrderDetailResponse,
  AdminOrderListQuery,
  AdminOrderRow,
  AdminReviewQueueQuery,
  AdminReviewQueueResponse,
} from '@repo/shared';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import { paginated, type WithMeta } from '../../../common/http/with-meta';
import { iso, pageWindow, type AdminReadView } from '../read/admin-read-view';
import { toAdminNote } from '../users/admin-user.mapper';
import { toAdminOrderDetail } from './admin-order-detail.mapper';
import { toAdminOrderRow } from './admin-order-row.mapper';
import { AdminOrdersReadRepository } from './admin-orders-read.repository';
import {
  AdminReviewQueueRepository,
  QUEUE_STATUSES,
  type QueueStatus,
} from './admin-review-queue.repository';

type Page<T> = Promise<WithMeta<readonly T[]>>;

const isQueued = (status: string, statuses: readonly QueueStatus[]): boolean =>
  (statuses as readonly string[]).includes(status);

/**
 * The admin's read side of orders (docs/04 «Admin → Buyurtmalar»): every user's orders, nothing
 * written. What a reader sees of cost and profit follows the view built from the role the guard
 * read on this request (D-78 (10)).
 */
@Injectable()
export class AdminOrdersReadService {
  constructor(
    private readonly repo: AdminOrdersReadRepository,
    private readonly queue: AdminReviewQueueRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async list(query: AdminOrderListQuery, view: AdminReadView): Page<AdminOrderRow> {
    const { rows, total } = await this.repo.list(query, pageWindow(query));
    const items = rows.map((row) => toAdminOrderRow(row, view));
    return paginated(items, { page: query.page, limit: query.limit, total });
  }

  /** NEEDS_REVIEW and HELD orders (or one of them), the longest waiting first. */
  async reviewQueue(
    query: AdminReviewQueueQuery,
    view: AdminReadView,
  ): Page<AdminReviewQueueResponse[number]> {
    const statuses = query.status === undefined ? QUEUE_STATUSES : [query.status];
    const { entries, total } = await this.queue.page(statuses, pageWindow(query));
    const rows = await this.repo.rowsInOrder(entries.map((entry) => entry.id));
    const entered = new Map(entries.map((entry) => [entry.id, entry.enteredAt]));
    const now = this.clock.now().getTime();
    const items = rows.flatMap((row) => {
      const enteredAt = entered.get(row.id);
      // The rows are read after the queue page (CR #5): an order that left the queue in between
      // (released, resolved) is not shown with a status the page did not ask for.
      if (enteredAt === undefined || !isQueued(row.status, statuses)) return [];
      const ageSec = Math.max(0, Math.floor((now - enteredAt.getTime()) / 1000));
      return [{ ...toAdminOrderRow(row, view), enteredAt: iso(enteredAt), ageSec }];
    });
    return paginated(items, { page: query.page, limit: query.limit, total });
  }

  async detail(orderId: string, view: AdminReadView): Promise<AdminOrderDetailResponse> {
    const snapshot = await this.repo.detailSnapshot(orderId);
    if (snapshot === null) throw new AppError('NOT_FOUND');
    const { detail, ledger, refundedTiyin, notes } = snapshot;
    const shown = notes.rows
      .map((row) => toAdminNote(row, notes.authors))
      .filter((note): note is AdminNote => note !== null);
    return toAdminOrderDetail(detail, { ledger, refundedTiyin, notes: shown }, view);
  }
}
