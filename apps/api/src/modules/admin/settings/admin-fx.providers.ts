import type { Provider, Type } from '@nestjs/common';
import { FxAdminRepository } from '../../fx-admin/fx-admin.repository';
import { AdminFxGuardService } from './admin-fx-guard.service';
import { AdminFxLimitRepository } from './admin-fx-limit.repository';
import { AdminFxLimitService } from './admin-fx-limit.service';
import { AdminFxWriteController } from './admin-fx-write.controller';
import { AdminFxWriteService } from './admin-fx-write.service';

// The FX writes and the guard view of the panel (docs/04 «Sozlamalar va kurs»). The owner CLI's
// FxAdminService is NOT here: it trusts its channel, not a session (operator-channel.e2e-spec.ts).
export const ADMIN_FX_CONTROLLERS: Type[] = [AdminFxWriteController];
export const ADMIN_FX_PROVIDERS: Provider[] = [
  FxAdminRepository,
  AdminFxWriteService,
  AdminFxLimitRepository,
  AdminFxLimitService,
  AdminFxGuardService,
];
