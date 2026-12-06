import type { Prisma } from '@repo/db';
import { LATE_WATCH_WINDOW_MS } from '@repo/shared';
import { HINT_REPEAT_MAX_AGE_MS, tonOf } from './late-hint-repeats';

// The pure parts of the late-facts step's reads (late-facts.repository.ts, phase 5 S9f): the rows
// a walk reads, its keyset paging, and the watch windows on the database clock (kept apart so the
// repository stays one readable file).

export interface LateItem {
  readonly transferId: string;
  readonly orderId: string;
}

export interface LateCursor {
  readonly createdAt: Date;
  readonly id: string;
}

export interface LatePage<T> {
  readonly items: readonly T[];
  /** Where the next page starts; null when this page reached the end (the walk wraps around). */
  readonly next: LateCursor | null;
}

export const NOT_SENT = ['EXPIRED', 'CONSUMED_UNMATCHED'] as const;

export const ROW = {
  id: true,
  createdAt: true,
  attempt: { select: { orderId: true, response: true, order: { select: { status: true } } } },
} as const;

export type Row = Prisma.TonTransferGetPayload<{ select: typeof ROW }>;

export function hasFact(row: Row, key: string): boolean {
  const fact = tonOf(row.attempt?.response ?? null)[key];
  return fact !== undefined && fact !== null;
}

export function objectOf(value: Prisma.JsonValue | undefined): Prisma.JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : null;
}

/** The hint row was written by the owner's CLI channel (CLI_OWNER_AUDIT_ACTOR in `after`). */
export function byOwnerCli(after: Prisma.JsonObject | null): boolean {
  const actor = objectOf(after?.['actor']);
  return actor?.['type'] === 'CLI' && actor['role'] === 'OWNER';
}

/** A CONFIRMED transfer is watched 72 h from its creation, or from its (late) confirmation (F10). */
export function confirmedWatch(nowMs: number): Prisma.TonTransferWhereInput {
  const since = new Date(nowMs - LATE_WATCH_WINDOW_MS);
  return { OR: [{ createdAt: { gt: since } }, { confirmedAt: { gt: since } }] };
}

/**
 * The `late` outcomes the late scan writes on a transfer that keeps its "not sent" state, each
 * sent with `tonLateConfirmed` <transferId> (ton-late.service lateConfirm): SEQNO_HELD (a unique
 * index refused the CONFIRMED: the seqno one, or the one-payload one with `uniqueOn`) and SUSPECT.
 * An OTHER_TRANSFER mark has its own repeat (`<T1>_<auditId>`, late-hint-repeats.ts).
 */
export const SCAN_MARK_OUTCOMES = ['SEQNO_HELD', 'SUSPECT'] as const;

/**
 * SA M-1 (S8 r7): an EXPIRED / CONSUMED_UNMATCHED transfer with a scan mark gets its alert queued
 * again under the same job id, like a late CONFIRMED one: watched 72 h from its creation or from
 * the mark's write (its attempt's `updatedAt`, the F10 rule with the only clock the mark has), and
 * never once the transfer is older than the notify dedupe less one day (R2: BullMQ still knows the
 * job id, so a repeat never reaches the owner twice).
 */
export function scanMarkWatch(nowMs: number): Prisma.TonTransferWhereInput {
  const since = new Date(nowMs - LATE_WATCH_WINDOW_MS);
  return {
    createdAt: { gt: new Date(nowMs - HINT_REPEAT_MAX_AGE_MS) },
    attempt: {
      OR: SCAN_MARK_OUTCOMES.map((outcome) => ({
        response: { path: ['ton', 'late', 'outcome'], equals: outcome },
      })),
    },
    AND: [{ OR: [{ createdAt: { gt: since } }, { attempt: { updatedAt: { gt: since } } }] }],
  };
}

export function after(cursor: LateCursor | null): Prisma.TonTransferWhereInput {
  if (cursor === null) return {};
  return {
    OR: [
      { createdAt: { gt: cursor.createdAt } },
      { createdAt: cursor.createdAt, id: { gt: cursor.id } },
    ],
  };
}

export function pageOf<T>(rows: readonly Row[], limit: number, items: readonly T[]): LatePage<T> {
  const last = rows[rows.length - 1];
  const next = rows.length < limit || last === undefined ? null : last;
  return { items, next: next === null ? null : { createdAt: next.createdAt, id: next.id } };
}
