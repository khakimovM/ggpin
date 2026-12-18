// The owner's manual rate (docs/04 «Sozlamalar va kurs», `POST /admin/fx`): OWNER only. The server
// decides whether the re-typed rate and the step-up code are needed (the jump rule, D-56 (3)).
import {
  AdminFxJumpLimitResponseSchema,
  AdminFxSetResponseSchema,
  type AdminFxJumpLimitBody,
  type AdminFxSetBody,
} from '@repo/shared';
import { apiFetch } from './client';

export const setFxRate = (body: AdminFxSetBody, idempotencyKey: string) =>
  apiFetch(
    { method: 'POST', path: '/admin/fx', body, idempotencyKey, group: 'settings' },
    AdminFxSetResponseSchema,
  );

/** The 24 h jump limit of the live TON rate (`POST /admin/fx/jump-limit`); raising takes a code. */
export const setFxJumpLimit = (body: AdminFxJumpLimitBody, idempotencyKey: string) =>
  apiFetch(
    { method: 'POST', path: '/admin/fx/jump-limit', body, idempotencyKey, group: 'settings' },
    AdminFxJumpLimitResponseSchema,
  );
