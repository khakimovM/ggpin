// The broadcasts of the dev mock as the API answers them: fixtures overlaid with what the mock
// writes stored, and the derived fields (recipient count, progress, quiet-hours pause) computed at
// read time. A SENDING broadcast "sends" for SEND_DURATION_MS after its start, then reads as DONE:
// no timers, the clock alone moves it.
import {
  AdminBroadcastAudienceQuerySchema,
  AdminBroadcastSchema,
  BROADCAST_PREVIEW_LENGTH,
  BroadcastStatusSchema,
  type AdminBroadcast,
  type AdminBroadcastRow,
} from '@repo/shared';
import { pageOf } from './data-common';
import { BROADCAST_FIXTURES, mockAudienceCount } from './fixtures-broadcasts';
import { readJournal, type Journal } from './mock-journal';
import { readMockState } from './mock-state';
import { fail, ok, type MockRoute } from './router';

export const SEND_DURATION_MS = 120_000;
const TASHKENT_OFFSET_MS = 5 * 3_600_000;

const emptyScenario = () => readMockState().scenario === 'empty';

/** The Tashkent calendar day of an instant ("2026-12-12"). */
export function tashkentDay(iso: string): string {
  return new Date(Date.parse(iso) + TASHKENT_OFFSET_MS).toISOString().slice(0, 10);
}

/** The next 09:00 in Tashkent after `now` (the end of the quiet hours). */
function quietEnd(now: Date): string {
  const local = new Date(now.getTime() + TASHKENT_OFFSET_MS);
  const end = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate(), 9);
  const next = end <= local.getTime() ? end + 86_400_000 : end;
  return new Date(next - TASHKENT_OFFSET_MS).toISOString();
}

/** The stored records (fixtures, then the journal's), newest first. */
export function storedBroadcasts(journal: Journal = readJournal()): AdminBroadcast[] {
  const byId = new Map<string, AdminBroadcast>(BROADCAST_FIXTURES.map((one) => [one.id, one]));
  for (const [id, record] of Object.entries(journal.broadcasts)) {
    byId.set(id, AdminBroadcastSchema.parse(record));
  }
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Counters of a broadcast that processed `processed` recipients (a few blocked, fewer failed). */
export function countersOf(processed: number) {
  const blockedCount = Math.floor(processed * 0.004);
  const failCount = Math.floor(processed / 5_000);
  return { sentCount: processed - blockedCount - failCount, failCount, blockedCount };
}

/** A stored record as read at `now`. */
export function broadcastView(stored: AdminBroadcast, now: Date): AdminBroadcast {
  if (stored.status === 'DRAFT') {
    return { ...stored, recipientCount: mockAudienceCount(stored.audience, emptyScenario()) };
  }
  if (stored.status !== 'SENDING' || stored.startedAt === null) {
    return { ...stored, recipientCount: null, pausedUntil: null };
  }
  const total = stored.recipientCount ?? 0;
  const quiet = readMockState().broadcastQuiet;
  const elapsed = quiet ? 0 : now.getTime() - Date.parse(stored.startedAt);
  if (elapsed >= SEND_DURATION_MS) {
    const finishedAt = new Date(Date.parse(stored.startedAt) + SEND_DURATION_MS).toISOString();
    return {
      ...stored,
      ...countersOf(total),
      status: 'DONE',
      recipientCount: null,
      pausedUntil: null,
      finishedAt,
      updatedAt: finishedAt,
    };
  }
  const processed = Math.floor((total * Math.max(0, elapsed)) / SEND_DURATION_MS);
  return {
    ...stored,
    ...countersOf(processed),
    recipientCount: total,
    pausedUntil: quiet ? quietEnd(now) : null,
  };
}

export function broadcastsView(now: Date, journal?: Journal): AdminBroadcast[] {
  return storedBroadcasts(journal).map((stored) => broadcastView(stored, now));
}

function rowOf(broadcast: AdminBroadcast): AdminBroadcastRow {
  return {
    id: broadcast.id,
    status: broadcast.status,
    preview: broadcast.textUz.slice(0, BROADCAST_PREVIEW_LENGTH),
    audience: broadcast.audience,
    hasImage: broadcast.image !== null,
    sentCount: broadcast.sentCount,
    failCount: broadcast.failCount,
    blockedCount: broadcast.blockedCount,
    testSentAt: broadcast.testSentAt,
    startedAt: broadcast.startedAt,
    finishedAt: broadcast.finishedAt,
    createdAt: broadcast.createdAt,
  };
}

const get = (pattern: string, handler: MockRoute['handler']): MockRoute => ({
  method: 'GET',
  pattern,
  permission: 'broadcasts.read',
  handler,
});

export const broadcastReadRoutes: readonly MockRoute[] = [
  get('/admin/broadcasts', ({ query, now }) => {
    const status = query.get('status');
    if (status !== null && !BroadcastStatusSchema.safeParse(status).success) {
      return fail('VALIDATION_ERROR', { fields: [{ path: 'status', code: 'INVALID' }] });
    }
    const rows = broadcastsView(now)
      .filter((one) => status === null || one.status === status)
      .map(rowOf);
    return pageOf(rows, query);
  }),
  // Before `:id`: the routes match in order.
  get('/admin/broadcasts/audience', ({ query }) => {
    const parsed = AdminBroadcastAudienceQuerySchema.safeParse(Object.fromEntries(query));
    if (!parsed.success) {
      return fail('VALIDATION_ERROR', { fields: [{ path: 'kind', code: 'INVALID' }] });
    }
    return ok({
      audience: parsed.data.audience,
      recipientCount: mockAudienceCount(parsed.data.audience, emptyScenario()),
    });
  }),
  get('/admin/broadcasts/:id', ({ params, now }) => {
    const found = broadcastsView(now).find((one) => one.id === params.id);
    return found ? ok(found) : fail('NOT_FOUND');
  }),
];
