import type { Provider, Type } from '@nestjs/common';
import { AdminBroadcastReadService } from './admin-broadcast-read.service';
import { AdminBroadcastWriteController } from './admin-broadcast-write.controller';
import { AdminBroadcastWriteService } from './admin-broadcast-write.service';
import { AdminBroadcastController } from './admin-broadcast.controller';
import { AdminBroadcastReplays } from './admin-broadcast.replays';
import { AdminBroadcastRepository } from './admin-broadcast.repository';

// «Rassilka» (docs/04, docs/07, D-106): the reads for every role, the writes for the OWNER. The
// send engine (BroadcastRepository, BroadcastScheduler) comes from NotificationsModule's exports.
export const ADMIN_BROADCAST_CONTROLLERS: Type[] = [
  AdminBroadcastController,
  AdminBroadcastWriteController,
];

export const ADMIN_BROADCAST_PROVIDERS: Provider[] = [
  AdminBroadcastRepository,
  AdminBroadcastReadService,
  AdminBroadcastWriteService,
  AdminBroadcastReplays,
];
