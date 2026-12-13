import { z } from 'zod';

/**
 * Broadcast limits (docs/07 «Rassilka», D-72 (11)). Part of EnvSchema.
 * - BROADCAST_DAILY_MAX: broadcasts that may START in one Tashkent day (1..10, default 2).
 * - BROADCAST_QUIET_HOURS: `HH:MM-HH:MM` in Tashkent time, the window in which nothing is sent
 *   (default 22:00-09:00; it may cross midnight). Equal ends (`00:00-00:00`) = no quiet hours.
 * - BROADCAST_RATE_PER_SEC: broadcast messages per second (1..25, default 25): the outbox worker
 *   itself sends at most 25/s overall (TG_OUTBOX_LIMITER), so more could never be honoured.
 */
export const BROADCAST_QUIET_HOURS_PATTERN =
  /^([01]\d|2[0-3]):([0-5]\d)-([01]\d|2[0-3]):([0-5]\d)$/;

export const broadcastEnvShape = {
  BROADCAST_DAILY_MAX: z.coerce.number().int().min(1).max(10).default(2),
  BROADCAST_QUIET_HOURS: z
    .string()
    .regex(BROADCAST_QUIET_HOURS_PATTERN, 'must be HH:MM-HH:MM (Tashkent time)')
    .default('22:00-09:00'),
  BROADCAST_RATE_PER_SEC: z.coerce.number().int().min(1).max(25).default(25),
} as const;
