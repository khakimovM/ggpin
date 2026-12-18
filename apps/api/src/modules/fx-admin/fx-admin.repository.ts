import { Injectable } from '@nestjs/common';
import { fxAnchorReads, type Prisma } from '@repo/db';
import {
  DERIVED_FX_SOURCE_PATTERN,
  LIVE_FX_SOURCES,
  MANUAL_FX_SOURCE,
  type FxPair,
  type ManualFxPair,
} from '@repo/shared';
import type { Db } from '../../infra/prisma/db';
import { PrismaService } from '../../infra/prisma/prisma.service';

export const FX_SET_ACTION = 'FX_SET';

export interface FxRow {
  readonly id: string;
  readonly pair: string;
  readonly rate: string;
  readonly source: string;
  readonly createdAt: Date;
}

/** Who the audit row names: the CLI, or an admin whose Idempotency-Key fixes the row's id. */
export type FxAuditActor =
  | { readonly actorType: 'CLI'; readonly actorId: null }
  | { readonly actorType: 'ADMIN'; readonly actorId: string; readonly id: string };

const ROW = { id: true, pair: true, rate: true, source: true, createdAt: true } as const;

/** The lowest and the highest rate of a set, each once (one row when they are the same row). */
function distinct(rows: readonly FxRow[]): FxRow[] {
  return rows.filter((row, at) => rows.findIndex((r) => r.id === row.id) === at);
}

/**
 * All Prisma access of the owner's manual rate (the CLI's `fx:set` and the panel's `POST
 * /admin/fx`). FxRate is append-only; the API writes it only here, in the owner's transaction
 * (the price book still only reads it).
 *
 * The 24 h jump rule needs only the window's lowest and highest rate: a move measured against the
 * reference, |new - r| / r, is largest at the smallest r below the new rate or the largest r above
 * it. So the database picks those two rows (`rate::numeric`, safe: FxRate_rate_check holds every
 * rate to a plain decimal) and no row cap can hide an old reference (audit L-1).
 */
@Injectable()
export class FxAdminRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.prisma.client.$transaction(fn);
  }

  get client(): Db {
    return this.prisma.client;
  }

  /** The live sync's anchor reads (@repo/db fx-anchors.ts), for `GET /admin/fx/guard`. */
  anchorReads(): ReturnType<typeof fxAnchorReads> {
    return fxAnchorReads(this.prisma.client);
  }

  /** Serialises `fx:set` runs until `tx` ends, so two runs never judge against the same history. */
  async lockFxSet(tx: Db): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('ggpin:fx:set'))::text`;
  }

  /** The highest and the lowest owner's rate of `pair` created in `[since, notAfter]`. */
  async manualExtremes(db: Db, pair: FxPair, since: Date, notAfter: Date): Promise<FxRow[]> {
    const rows = await db.$queryRaw<FxRow[]>`
      (SELECT "id", "pair", "rate", "source", "createdAt" FROM "FxRate"
        WHERE "pair" = ${pair} AND "source" = ${MANUAL_FX_SOURCE}
          AND "createdAt" >= ${since} AND "createdAt" <= ${notAfter}
        ORDER BY "rate"::numeric DESC, "id" ASC LIMIT 1)
      UNION ALL
      (SELECT "id", "pair", "rate", "source", "createdAt" FROM "FxRate"
        WHERE "pair" = ${pair} AND "source" = ${MANUAL_FX_SOURCE}
          AND "createdAt" >= ${since} AND "createdAt" <= ${notAfter}
        ORDER BY "rate"::numeric ASC, "id" ASC LIMIT 1)`;
    return distinct(rows);
  }

  /**
   * The highest and the lowest derived TON_UZS rate created in `[since, notAfter]` of the owner's
   * class (`derived:<TON_USDT id>*<USDT_UZS id>`): each parent is the owner's row or the live row
   * of its pair, and at least one is the owner's (K1 decision 1c: `fx:set` derives from one
   * manual pair and the other pair's newest trusted row).
   *
   * The source must match `DERIVED_FX_SOURCE_PATTERN` whole, the same anchored pattern as
   * `parseDerivedFxSource` (K1 CR I-1): a prefix test with `split_part` would also read
   * `derived:<a>*<b>*junk` as the pair `<a>*<b>`. `regexp_match` gives NULL for any other text,
   * and a NULL id joins nothing.
   */
  async manualDerivedExtremes(db: Db, since: Date, notAfter: Date): Promise<FxRow[]> {
    const rows = await db.$queryRaw<FxRow[]>`
      WITH "p" AS (
        SELECT c."id", c."pair", c."rate", c."source", c."createdAt",
          regexp_match(c."source", ${DERIVED_FX_SOURCE_PATTERN}) AS "parents"
        FROM "FxRate" c
        WHERE c."pair" = 'TON_UZS'
          AND c."createdAt" >= ${since} AND c."createdAt" <= ${notAfter}
      ), "d" AS (
        SELECT p."id", p."pair", p."rate", p."source", p."createdAt" FROM "p"
        JOIN "FxRate" a ON a."pair" = 'TON_USDT'
          AND a."source" IN (${MANUAL_FX_SOURCE}, ${LIVE_FX_SOURCES.TON_USDT})
          AND a."id" = p."parents"[1]
        JOIN "FxRate" b ON b."pair" = 'USDT_UZS'
          AND b."source" IN (${MANUAL_FX_SOURCE}, ${LIVE_FX_SOURCES.USDT_UZS})
          AND b."id" = p."parents"[2]
        WHERE p."parents" IS NOT NULL
          AND (a."source" = ${MANUAL_FX_SOURCE} OR b."source" = ${MANUAL_FX_SOURCE})
      )
      (SELECT * FROM "d" ORDER BY "rate"::numeric DESC, "id" ASC LIMIT 1)
      UNION ALL
      (SELECT * FROM "d" ORDER BY "rate"::numeric ASC, "id" ASC LIMIT 1)`;
    return distinct(rows);
  }

  /**
   * The newest TON_UZS derived from trusted rows stamped no later than `notAfter`, however old.
   * `liveOnly`: both parents are their pair's live row (the market reference of M-1, which the
   * owner cannot move); otherwise each parent is the owner's or its pair's live row.
   */
  async latestDerived(db: Db, notAfter: Date, liveOnly: boolean): Promise<FxRow | null> {
    const ton = liveOnly
      ? [LIVE_FX_SOURCES.TON_USDT]
      : [MANUAL_FX_SOURCE, LIVE_FX_SOURCES.TON_USDT];
    const usdt = liveOnly
      ? [LIVE_FX_SOURCES.USDT_UZS]
      : [MANUAL_FX_SOURCE, LIVE_FX_SOURCES.USDT_UZS];
    const [row] = await db.$queryRaw<FxRow[]>`
      SELECT c."id", c."pair", c."rate", c."source", c."createdAt"
        FROM "FxRate" c
        CROSS JOIN LATERAL regexp_match(c."source", ${DERIVED_FX_SOURCE_PATTERN}) AS p("ids")
        JOIN "FxRate" a ON a."id" = p."ids"[1] AND a."pair" = 'TON_USDT'
          AND a."source" = ANY(${ton}::text[])
        JOIN "FxRate" b ON b."id" = p."ids"[2] AND b."pair" = 'USDT_UZS'
          AND b."source" = ANY(${usdt}::text[])
        WHERE c."pair" = 'TON_UZS' AND c."createdAt" <= ${notAfter}
        ORDER BY c."createdAt" DESC, c."id" DESC LIMIT 1`;
    return row ?? null;
  }

  /** True when an owner's row of `pair` was created after `after` (the database clock). */
  async manualSetAfter(db: Db, pair: FxPair, after: Date): Promise<boolean> {
    const row = await db.fxRate.findFirst({
      where: { pair, source: MANUAL_FX_SOURCE, createdAt: { gt: after } },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * The newest TRUSTED row of `pair` (the owner's or the pair's live row) stamped no later than
   * `notAfter`, however old: what `fx:set` derives TON_UZS with (decision 1c), and the M-1
   * reference when the pair has no live row at all.
   */
  latestTrusted(db: Db, pair: ManualFxPair, notAfter: Date): Promise<FxRow | null> {
    return db.fxRate.findFirst({
      where: {
        pair,
        source: { in: [MANUAL_FX_SOURCE, LIVE_FX_SOURCES[pair]] },
        createdAt: { lte: notAfter },
      },
      select: ROW,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  /**
   * The newest LIVE row of `pair` stamped no later than `notAfter`, however old: the market rate a
   * new owner rate is compared with (M-1). The owner's own rows never count here, so a chain of
   * small steps cannot move the reference.
   */
  latestLive(db: Db, pair: ManualFxPair, notAfter: Date): Promise<FxRow | null> {
    return db.fxRate.findFirst({
      where: { pair, source: LIVE_FX_SOURCES[pair], createdAt: { lte: notAfter } },
      select: ROW,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  /** The newest row of `pair` (any source) stamped no later than `notAfter`. */
  latest(db: Db, pair: FxPair, notAfter: Date): Promise<FxRow | null> {
    return db.fxRate.findFirst({
      where: { pair, createdAt: { lte: notAfter } },
      select: ROW,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
  }

  byId(id: string): Promise<FxRow | null> {
    return this.prisma.client.fxRate.findUnique({ where: { id }, select: ROW });
  }

  /**
   * The database clock (D-35 (g)), the real time of this statement (`clock_timestamp()`, not the
   * transaction's start). `fx:set` reads it once and stamps every row it writes with it. Read as
   * epoch milliseconds, independent of the session's TimeZone (audit L1, `readDatabaseNow`).
   */
  async dbNow(db: Db): Promise<Date> {
    const [row] = await db.$queryRaw<{ ms: bigint }[]>`
      SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS "ms"`;
    if (row === undefined) throw new Error('the database returned no clock');
    return new Date(Number(row.ms));
  }

  /**
   * `createdAt` is passed explicitly: the caller's `dbNow` read. Prisma 7 computes
   * `@default(now())` in the Node process (the CLI host's clock), and the live rows are stamped by
   * the database (migration k1_live_price_db_clock), so the column default would put the owner's
   * rows on another clock than the live ones (delta CR 1).
   */
  insert(
    tx: Db,
    data: { pair: FxPair; rate: string; source: string; createdAt: Date },
  ): Promise<FxRow> {
    return tx.fxRate.create({ data, select: ROW });
  }

  createAudit(
    tx: Db,
    data: FxAuditActor & {
      targetId: string;
      before: Prisma.InputJsonObject;
      after: Prisma.InputJsonObject;
      reason: string;
      ip: string | null;
    },
  ): Promise<{ id: string }> {
    return tx.auditLog.create({
      data: {
        action: FX_SET_ACTION,
        targetType: 'FxRate',
        ...data,
      },
      select: { id: true },
    });
  }
}
