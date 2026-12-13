import type { Prisma } from '@repo/db';
import { BroadcastAudienceSchema, type BroadcastAudience } from '@repo/shared';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Who a broadcast goes to (docs/07 «Rassilka», D-72 (11)). Every audience excludes users who
 * turned marketing off (`marketingOptOut`), who are blocked by an admin (`isBlocked`) and who
 * blocked the bot (`botBlockedAt`, a Telegram 403 or my_chat_member "kicked").
 * - `all`: everybody else;
 * - `locale`: `User.locale` is the language;
 * - `active`: `User.lastSeenAt` (refreshed by every bot update and every Mini App login) is within
 *   the last `days` days of `now`;
 * - `buyers`: at least one order in status DELIVERED (a refunded order no longer counts).
 */
export function audienceWhere(audience: BroadcastAudience, now: Date): Prisma.UserWhereInput {
  const base: Prisma.UserWhereInput = {
    marketingOptOut: false,
    isBlocked: false,
    botBlockedAt: null,
  };
  switch (audience.kind) {
    case 'all':
      return base;
    case 'locale':
      return { ...base, locale: audience.locale };
    case 'active':
      return { ...base, lastSeenAt: { gte: new Date(now.getTime() - audience.days * DAY_MS) } };
    case 'buyers':
      return { ...base, orders: { some: { status: 'DELIVERED' } } };
  }
}

/** The stored `Broadcast.audience` JSON, or null when it does not parse (never sent to anybody). */
export function parseStoredAudience(value: unknown): BroadcastAudience | null {
  const parsed = BroadcastAudienceSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}
