import { Injectable } from '@nestjs/common';
import type { AdminBroadcastResponse } from '@repo/shared';
import type { AdminAuditRow } from '../write/admin-write.repository';
import { AdminBroadcastReadService } from './admin-broadcast-read.service';
import { AdminBroadcastRepository } from './admin-broadcast.repository';

/**
 * The answer to a replayed broadcast write (docs/04 «Admin» — `Idempotency-Key`): the broadcast
 * as it is NOW, with the first call's auditId and `applied: false`. Nothing is written, nothing
 * is sent again (a replayed test or send queues no message). Every broadcast audit row targets
 * the broadcast id (a create's too), so one replay fits all five writes.
 */
@Injectable()
export class AdminBroadcastReplays {
  constructor(
    private readonly reads: AdminBroadcastReadService,
    private readonly repo: AdminBroadcastRepository,
  ) {}

  async answer(row: AdminAuditRow): Promise<AdminBroadcastResponse> {
    const broadcast = await this.reads.view(this.repo.client(), row.targetId);
    return { broadcast, auditId: row.id, applied: false };
  }
}
