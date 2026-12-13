import { z } from 'zod';

/**
 * Broadcast limits (docs/07 «Rassilka», D-72 (11), D-106). Part of EnvSchema.
 * - BROADCAST_DAILY_MAX: broadcasts that may START in one Tashkent day (1..10, default 2).
 * - BROADCAST_RATE_PER_SEC: broadcast messages per second (1..25, default 25): the outbox worker
 *   itself sends at most 25/s overall (TG_OUTBOX_LIMITER), so more could never be honoured.
 * No quiet hours: the owner sends at any time (owner decision 2026-12-13, D-106).
 */
export const broadcastEnvShape = {
  BROADCAST_DAILY_MAX: z.coerce.number().int().min(1).max(10).default(2),
  BROADCAST_RATE_PER_SEC: z.coerce.number().int().min(1).max(25).default(25),
} as const;
