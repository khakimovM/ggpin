import { Injectable } from '@nestjs/common';
import {
  DERIVED_FX_SOURCE_PATTERN,
  DERIVED_FX_SOURCE_PREFIX,
  LIVE_FX_SOURCES,
  MANUAL_FX_SOURCE,
  compareRates,
  derivedFxProblem,
  type FxPair,
} from '@repo/shared';
import { PrismaService } from '../infra/prisma/prisma.service';
import type { StoredFxRate } from './pricing-sync.repository';

/** The reference rows of one live rate (D-35 (b), (c), (e)); see LiveFxGuard. */
export interface FxReferences {
  /** The lowest and the highest same-class row of the window (one row when they coincide). */
  readonly extremes: readonly StoredFxRate[];
  /** The owner's newest `fx:set` row of the 24 h window (the confirmation anchor), if any. */
  readonly manual: StoredFxRate | null;
}

export interface StoredCost {
  readonly id: string;
  readonly costMinor: bigint;
  readonly createdAt: Date;
}

function distinct(rows: readonly StoredFxRate[]): StoredFxRate[] {
  return rows.filter((row, at) => rows.findIndex((r) => r.id === row.id) === at);
}

/**
 * The reads of the live price sync (K1/K2). Every window is `[since, until]` with `until` = the
 * database's now + MAX_CLOCK_SKEW_MS (computed by the caller). The extremes are picked by the
 * database (`rate::numeric`, safe: FxRate_rate_check keeps every rate a plain decimal), like the
 * owner's `fx:set` (fx-admin.repository.ts), so no row cap can hide an old reference. Tagged raw
 * SQL with bound parameters only.
 */
@Injectable()
export class LivePriceRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The database clock (D-35 (g)): the live sync compares its own clock with it. */
  async dbNow(): Promise<Date> {
    const [row] = await this.prisma.client.$queryRaw<
      { now: Date }[]
    >`SELECT clock_timestamp() AS "now"`;
    if (row === undefined) throw new Error('the database returned no clock');
    return row.now;
  }

  /** The newest owner's rate of `pair` in `[since, until]`. */
  async latestManual(pair: FxPair, since: Date, until: Date): Promise<StoredFxRate | null> {
    return this.prisma.client.fxRate.findFirst({
      where: { pair, source: MANUAL_FX_SOURCE, createdAt: { gte: since, lte: until } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, pair: true, rate: true, createdAt: true },
    });
  }

  /** The lowest and highest row of `pair` labelled `source` in `[since, until]`. */
  async extremes(pair: FxPair, source: string, since: Date, until: Date): Promise<StoredFxRate[]> {
    const rows = await this.prisma.client.$queryRaw<StoredFxRate[]>`
      (SELECT "id", "pair", "rate", "createdAt" FROM "FxRate"
        WHERE "pair" = ${pair} AND "source" = ${source}
          AND "createdAt" >= ${since} AND "createdAt" <= ${until}
        ORDER BY "rate"::numeric DESC, "id" ASC LIMIT 1)
      UNION ALL
      (SELECT "id", "pair", "rate", "createdAt" FROM "FxRate"
        WHERE "pair" = ${pair} AND "source" = ${source}
          AND "createdAt" >= ${since} AND "createdAt" <= ${until}
        ORDER BY "rate"::numeric ASC, "id" ASC LIMIT 1)`;
    return distinct(rows);
  }

  /**
   * Derived TON_UZS rows of `[since, until]` with trusted parents, newest first:
   * - 'live': both parents are the live rows (LIVE_FX_SOURCES);
   * - 'owner': each parent is live or the owner's `manual` row of its pair, and at least one is
   *   the owner's — what `fx:set` writes for one pair (the other parent: that pair's newest trusted
   *   row). The owner's confirmation of a move therefore reaches the derived rate too.
   * The caller takes the newest one, or `extremesOf` them.
   */
  async derived(
    parents: 'live' | 'owner',
    since: Date,
    until: Date,
    newest = false,
  ): Promise<StoredFxRate[]> {
    const rows = (await this.trustedDerived(since, until)).filter((row) =>
      parents === 'live' ? !row.ownerParent : row.ownerParent,
    );
    const plain = rows.map(({ id, pair, rate, createdAt }) => ({ id, pair, rate, createdAt }));
    if (newest) return plain.slice(0, 1);
    return extremesOf(plain);
  }

  /**
   * The TON_USDT the Fragment cost is priced from (K2; SA L-a, CR3): the TON_USDT parent of the
   * newest trusted derived TON_UZS of `[since, until]` — the very rate the api converts the
   * so'm price with — and only while that parent itself is stamped after `since` (fresh). No
   * derived row, or a stale parent: null (NOFX). An owner's `fx:set` reaches it through the
   * derived row `fx:set` writes.
   */
  async latestCostTonUsdt(since: Date, until: Date): Promise<StoredFxRate | null> {
    const [newest] = await this.trustedDerived(since, until);
    if (newest === undefined || newest.tonUsdt.createdAt < since) return null;
    return newest.tonUsdt;
  }

  // Every derived TON_UZS of the window whose TON_USDT parent is live or manual and whose USDT_UZS
  // parent is live or manual, newest first, with its TON_USDT parent and its class. The source must
  // be exactly `derived:<id>*<id>` (parseDerivedFxSource's shape; split_part alone would also
  // accept a third '*' part), and each row must recompute from its parents, which were fresh when
  // it was written (derivedFxProblem at the row's own createdAt: the 24 h reference window keeps
  // its old rows) (SA L-3).
  private async trustedDerived(since: Date, until: Date) {
    const prefix = DERIVED_FX_SOURCE_PREFIX;
    const manual = MANUAL_FX_SOURCE;
    const rows = await this.prisma.client.$queryRaw<
      {
        id: string;
        pair: string;
        rate: string;
        source: string;
        createdAt: Date;
        tonId: string;
        tonRate: string;
        tonSource: string;
        tonCreatedAt: Date;
        usdtId: string;
        usdtRate: string;
        usdtSource: string;
        usdtCreatedAt: Date;
        ownerParent: boolean;
      }[]
    >`
      SELECT d."id", d."pair", d."rate", d."source", d."createdAt",
             a."id" AS "tonId", a."rate" AS "tonRate", a."source" AS "tonSource",
             a."createdAt" AS "tonCreatedAt",
             b."id" AS "usdtId", b."rate" AS "usdtRate", b."source" AS "usdtSource",
             b."createdAt" AS "usdtCreatedAt",
             (a."source" = ${manual} OR b."source" = ${manual}) AS "ownerParent"
        FROM "FxRate" d
        JOIN "FxRate" a ON a."pair" = 'TON_USDT'
          AND a."source" IN (${LIVE_FX_SOURCES.TON_USDT}, ${manual})
          AND a."id" = split_part(substr(d."source", length(${prefix}) + 1), '*', 1)
        JOIN "FxRate" b ON b."pair" = 'USDT_UZS'
          AND b."source" IN (${LIVE_FX_SOURCES.USDT_UZS}, ${manual})
          AND b."id" = split_part(substr(d."source", length(${prefix}) + 1), '*', 2)
        WHERE d."pair" = 'TON_UZS' AND d."source" ~ ${DERIVED_FX_SOURCE_PATTERN}
          AND d."createdAt" >= ${since} AND d."createdAt" <= ${until}
        ORDER BY d."createdAt" DESC, d."id" DESC`;
    return rows.flatMap((row) => {
      const tonUsdt = {
        id: row.tonId,
        pair: 'TON_USDT',
        rate: row.tonRate,
        source: row.tonSource,
        createdAt: row.tonCreatedAt,
      };
      const usdtUzs = {
        id: row.usdtId,
        pair: 'USDT_UZS',
        rate: row.usdtRate,
        source: row.usdtSource,
        createdAt: row.usdtCreatedAt,
      };
      if (derivedFxProblem(row, [tonUsdt, usdtUzs], row.createdAt) !== null) return [];
      return [
        {
          id: row.id,
          pair: row.pair,
          rate: row.rate,
          createdAt: row.createdAt,
          ownerParent: row.ownerParent,
          tonUsdt: {
            id: tonUsdt.id,
            pair: 'TON_USDT',
            rate: tonUsdt.rate,
            createdAt: tonUsdt.createdAt,
          },
        },
      ];
    });
  }

  /**
   * The previous cost row of one product (and pack) from the same source, in `[since, until]`; with
   * `supplierSku`, only of that supplier code (another code is another thing to buy).
   */
  previousCost(
    productId: string,
    skuId: string | null,
    source: string,
    since: Date,
    until: Date,
    supplierSku?: string,
  ): Promise<StoredCost | null> {
    return this.prisma.client.costSnapshot.findFirst({
      where: {
        productId,
        skuId,
        source,
        ...(supplierSku === undefined ? {} : { supplierSku }),
        createdAt: { gte: since, lte: until },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { id: true, costMinor: true, createdAt: true },
    });
  }
}

/** The lowest and the highest rate of `rows` (one row when they coincide), exactly compared. */
function extremesOf(rows: readonly StoredFxRate[]): StoredFxRate[] {
  const sorted = [...rows].sort((a, b) => compareRates('TON_UZS', a.rate, b.rate));
  const ends = [sorted.at(-1), sorted[0]].filter((r): r is StoredFxRate => r !== undefined);
  return distinct(ends);
}

export type LiveFxReads = Pick<
  LivePriceRepository,
  'dbNow' | 'latestManual' | 'extremes' | 'derived'
>;
export type LiveCostReads = Pick<
  LivePriceRepository,
  'dbNow' | 'latestCostTonUsdt' | 'previousCost'
>;
