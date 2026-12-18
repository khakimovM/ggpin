import type { Prisma } from '@repo/db';
import {
  MANUAL_FX_SOURCE,
  MAX_CLOCK_SKEW_MS,
  ManualFxPairSchema,
  ManualFxRateSchema,
  derivedFxSource,
  type ManualFxPair,
} from '@repo/shared';
import { validationError } from '../../common/admin/admin-input';
import type { Clock } from '../../common/clock/clock';
import type { Db } from '../../infra/prisma/db';
import { planFx, type FxPlan } from './fx-admin.plan';
import type { FxAdminRepository, FxAuditActor, FxRow } from './fx-admin.repository';

// The one way an owner's manual rate is planned and written, for both callers: the owner CLI
// (FxAdminService) and the admin panel (AdminFxWriteService). Each keeps its own identity and code
// checks; the bounds, the interval, the jump flags, the database clock, the derived TON_UZS and
// the audit row are the same code.

/**
 * The host's clock may differ from the database's by at most this (30 s), like the worker's live
 * sync (LIVE_CLOCK_MAX_DRIFT_MS): rows are stamped with the database clock either way, this only
 * refuses a host whose clock is clearly wrong (delta CR 1).
 */
export const FX_SET_MAX_CLOCK_DRIFT_MS = MAX_CLOCK_SKEW_MS / 2;

export interface FxWriteDeps {
  readonly repo: FxAdminRepository;
  readonly clock: Clock;
}

export interface CheckedFx {
  readonly pair: ManualFxPair;
  readonly rate: string;
}

export function checkedFx(request: { readonly pair: string; readonly rate: string }): CheckedFx {
  const pair = ManualFxPairSchema.safeParse(request.pair);
  if (!pair.success) throw validationError('pair');
  const rate = ManualFxRateSchema.safeParse(request.rate);
  if (!rate.success) throw validationError('rate');
  return { pair: pair.data, rate: rate.data };
}

/**
 * The database clock, refused (CLOCK_SKEW, nothing written) when this host's clock is more than
 * FX_SET_MAX_CLOCK_DRIFT_MS away from it: the same bound the live sync uses (D-35 (g)).
 */
async function databaseNow({ repo, clock }: FxWriteDeps, db: Db): Promise<Date> {
  const now = await repo.dbNow(db);
  if (Math.abs(clock.now().getTime() - now.getTime()) > FX_SET_MAX_CLOCK_DRIFT_MS) {
    throw validationError('clock', 'CLOCK_SKEW');
  }
  return now;
}

/** What a write of this rate would do now (outside any transaction). */
export async function previewFx(deps: FxWriteDeps, fx: CheckedFx): Promise<FxPlan> {
  const db = deps.repo.client;
  return planFx(deps.repo, db, { ...fx, now: await databaseNow(deps, db) });
}

export interface FxWriteAudit {
  readonly actor: FxAuditActor;
  readonly reason: string;
  readonly ip: string | null;
  /** The caller's own `after` fields (who did it, `otpVerified`). */
  readonly after: Prisma.InputJsonObject;
}

export interface FxWritten {
  readonly auditId: string;
  readonly row: FxRow;
  readonly derived: FxRow | null;
  readonly derivedSkip: string | null;
}

/**
 * Inside the caller's transaction: takes the advisory lock, plans again under it, lets the caller
 * refuse the fresh plan (`confirm`: the re-typed rate and the code), then writes the manual row,
 * the derived TON_UZS and the AuditLog row (FX_SET). ONE database clock reading (after the lock) is
 * the plan's `now` and every row's createdAt.
 */
export async function writeFx(
  deps: FxWriteDeps,
  tx: Db,
  fx: CheckedFx,
  confirm: (fresh: FxPlan) => void,
  audit: FxWriteAudit,
): Promise<FxWritten> {
  const { repo } = deps;
  const { pair, rate } = fx;
  await repo.lockFxSet(tx);
  const now = await databaseNow(deps, tx);
  const fresh = await planFx(repo, tx, { pair, rate, now });
  confirm(fresh);
  const row = await repo.insert(tx, { pair, rate, source: MANUAL_FX_SOURCE, createdAt: now });
  let derived: FxRow | null = null;
  if (fresh.derived !== null) {
    const tonUsdtId = pair === 'TON_USDT' ? row.id : fresh.derived.other.id;
    const usdtUzsId = pair === 'USDT_UZS' ? row.id : fresh.derived.other.id;
    derived = await repo.insert(tx, {
      pair: 'TON_UZS',
      rate: fresh.derived.rate,
      source: derivedFxSource(tonUsdtId, usdtUzsId),
      createdAt: now,
    });
  }
  const { previous } = fresh;
  const written = await repo.createAudit(tx, {
    ...audit.actor,
    targetId: row.id,
    before: {
      previous:
        previous === null
          ? null
          : { id: previous.id, rate: previous.rate, source: previous.source },
    },
    // The caller's fields first: the server's own facts are written last, so no caller can
    // overwrite the flags, the rate or the derived row in the audit.
    after: {
      ...audit.after,
      pair,
      rate,
      source: MANUAL_FX_SOURCE,
      derived: derived === null ? null : { id: derived.id, rate: derived.rate },
      derivedSkip: fresh.derivedSkip,
      flags: fresh.flags,
    },
    reason: audit.reason,
    ip: audit.ip,
  });
  return { auditId: written.id, row, derived, derivedSkip: fresh.derivedSkip };
}
