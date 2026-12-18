import { MANUAL_FX_SOURCE, type FxAnchorReads, type FxPair } from '@repo/shared';
import type { Tx } from '../ledger/ledger.js';

// Which FxRate rows a live rate is compared with, in ONE place for the worker's live sync (the
// guard itself) and the admin API (which shows the guard's figures), so the panel can never show
// other anchors than the sync uses. Reads only. The window and the rule live in @repo/shared
// (pricing/live-fx-guard.ts `liveFxReferences`, `judgeLiveRate`).

export interface FxAnchorRow {
  readonly id: string;
  readonly pair: string;
  readonly rate: string;
  readonly createdAt: Date;
}

/** The newest owner's rate of `pair` in `[since, until]`. */
export function latestManualFxRate(
  db: Tx,
  pair: FxPair,
  since: Date,
  until: Date,
): Promise<FxAnchorRow | null> {
  return db.fxRate.findFirst({
    where: { pair, source: MANUAL_FX_SOURCE, createdAt: { gte: since, lte: until } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, pair: true, rate: true, createdAt: true },
  });
}

/**
 * The lowest and highest row of `pair` labelled `source` in `[since, until]`, picked by the
 * database (`rate::numeric`, safe: FxRate_rate_check keeps every rate a plain decimal), so no row
 * cap can hide an old reference. One row when they coincide. Tagged raw SQL, bound parameters only.
 */
export async function fxRateExtremes(
  db: Tx,
  pair: FxPair,
  source: string,
  since: Date,
  until: Date,
): Promise<FxAnchorRow[]> {
  const rows = await db.$queryRaw<FxAnchorRow[]>`
    (SELECT "id", "pair", "rate", "createdAt" FROM "FxRate"
      WHERE "pair" = ${pair} AND "source" = ${source}
        AND "createdAt" >= ${since} AND "createdAt" <= ${until}
      ORDER BY "rate"::numeric DESC, "id" ASC LIMIT 1)
    UNION ALL
    (SELECT "id", "pair", "rate", "createdAt" FROM "FxRate"
      WHERE "pair" = ${pair} AND "source" = ${source}
        AND "createdAt" >= ${since} AND "createdAt" <= ${until}
      ORDER BY "rate"::numeric ASC, "id" ASC LIMIT 1)`;
  return rows.filter((row, at) => rows.findIndex((r) => r.id === row.id) === at);
}

/** The reads `liveFxReferences` asks for, on this client. */
export function fxAnchorReads(db: Tx): FxAnchorReads<FxAnchorRow> {
  return {
    latestManual: (pair, since, until) => latestManualFxRate(db, pair, since, until),
    extremes: (pair, source, since, until) => fxRateExtremes(db, pair, source, since, until),
  };
}
