import { Inject, Injectable } from '@nestjs/common';
import type {
  AdminBroadcast,
  AdminBroadcastAudienceResponse,
  AdminBroadcastListQuery,
  AdminBroadcastRow,
  BroadcastAudience,
} from '@repo/shared';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { AppError } from '../../../common/exceptions/app-error';
import { paginated, type WithMeta } from '../../../common/http/with-meta';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import type { Db } from '../../../infra/prisma/db';
import {
  parseQuietHours,
  quietUntil,
  type QuietWindow,
} from '../../notifications/broadcast/broadcast-schedule';
import { BroadcastRepository } from '../../notifications/broadcast/broadcast.repository';
import { AdminBroadcastRepository } from './admin-broadcast.repository';
import { broadcastStatusOf, toAdminBroadcast, toAdminBroadcastRow } from './admin-broadcast.mapper';

/**
 * The reads of the broadcasts (docs/04 «Rassilka», `broadcasts.read`: every admin role) and the
 * one view every write answers with (read inside the write's transaction).
 */
@Injectable()
export class AdminBroadcastReadService {
  private readonly quiet: QuietWindow | null;

  constructor(
    private readonly repo: AdminBroadcastRepository,
    private readonly sends: BroadcastRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.quiet = parseQuietHours(config.BROADCAST_QUIET_HOURS);
  }

  async list(query: AdminBroadcastListQuery): Promise<WithMeta<readonly AdminBroadcastRow[]>> {
    const { rows, total } = await this.repo.list(this.repo.client(), query);
    return paginated(rows.map(toAdminBroadcastRow), {
      page: query.page,
      limit: query.limit,
      total,
    });
  }

  detail(id: string): Promise<AdminBroadcast> {
    return this.view(this.repo.client(), id);
  }

  async audience(audience: BroadcastAudience): Promise<AdminBroadcastAudienceResponse> {
    const now = this.clock.now();
    return { audience, recipientCount: await this.recipients(this.repo.client(), audience, now) };
  }

  recipients(db: Db, audience: BroadcastAudience, now: Date): Promise<number> {
    return this.sends.countAudience(db, audience, now);
  }

  /** A broadcast as the panel shows it; unknown id -> 404. */
  async view(db: Db, id: string): Promise<AdminBroadcast> {
    const row = await this.repo.find(db, id);
    if (row === null) throw new AppError('NOT_FOUND');
    const now = this.clock.now();
    const status = broadcastStatusOf(row);
    const live = status === 'DRAFT' || status === 'SENDING';
    const base = toAdminBroadcast(row, null, null);
    const recipientCount = live ? await this.recipients(db, base.audience, now) : null;
    const pausedUntil = status === 'SENDING' ? quietUntil(now, this.quiet) : null;
    return toAdminBroadcast(row, recipientCount, pausedUntil);
  }
}
