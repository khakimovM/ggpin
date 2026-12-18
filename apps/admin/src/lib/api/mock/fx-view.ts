// The rates of the dev mock: the fixtures plus what the owner set, newest first; and the guard view
// of them, computed with the shared rule of the live sync.
import {
  ADMIN_MANUAL_FX_PAIRS,
  FX_DOWNSIDE_DEFAULT_BPS,
  FX_MAX_JUMP_BPS,
  LIVE_FX_SOURCES,
  LIVE_FX_WINDOW_MS,
  MANUAL_FX_RATE_BOUNDS,
  MANUAL_FX_SOURCE,
  TON_JUMP_LIMIT_DEFAULT_BPS,
  TON_JUMP_LIMIT_MAX_BPS,
  TON_JUMP_LIMIT_MIN_BPS,
  fxAnchorRange,
  fxRateMovesMoreThan,
  liveFxAcceptRange,
  liveFxMaxJumpBps,
  type AdminFxGuardResponse,
  type AdminFxRate,
  type AdminFxSetBody,
} from '@repo/shared';
import { FX_HISTORY } from './fixtures-catalog';
import { readJournal, type Journal } from './mock-journal';

export const fxRatesView = (journal: Journal = readJournal()): readonly AdminFxRate[] => [
  ...journal.fxRates,
  ...FX_HISTORY,
];

export function latestRate(pair: AdminFxRate['pair'], journal?: Journal): AdminFxRate | undefined {
  return fxRatesView(journal).find((row) => row.pair === pair);
}

export const fxJumpLimitBps = (journal: Journal = readJournal()): number =>
  journal.fxJumpLimit?.maxJumpBps ?? TON_JUMP_LIMIT_DEFAULT_BPS;

/** `GET /admin/fx/guard`: every rate of 24 h, from the owner's newest one when there is one. */
export function fxGuardView(now: Date): AdminFxGuardResponse {
  const journal = readJournal();
  const bps = fxJumpLimitBps(journal);
  const since = new Date(now.getTime() - LIVE_FX_WINDOW_MS).toISOString();
  return {
    at: now.toISOString(),
    jumpLimit: {
      maxJumpBps: bps,
      defaultBps: TON_JUMP_LIMIT_DEFAULT_BPS,
      minBps: TON_JUMP_LIMIT_MIN_BPS,
      maxBps: TON_JUMP_LIMIT_MAX_BPS,
      setAt: journal.fxJumpLimit?.setAt ?? null,
    },
    pairs: ADMIN_MANUAL_FX_PAIRS.map((pair) => {
      const rows = fxRatesView(journal).filter((row) => row.pair === pair);
      const recent = rows.filter((row) => row.createdAt >= since);
      const owner = recent.findIndex((row) => row.source === MANUAL_FX_SOURCE);
      const references = {
        extremes: owner < 0 ? recent : recent.slice(0, owner + 1),
        manual: null,
      };
      const maxJumpBps = liveFxMaxJumpBps(pair, bps);
      const downsideBps = pair === 'USDT_UZS' ? FX_DOWNSIDE_DEFAULT_BPS : null;
      const bounds = MANUAL_FX_RATE_BOUNDS[pair];
      const range = fxAnchorRange(pair, references);
      return {
        pair,
        current: rows[0] ?? null,
        anchors: range === null ? null : { ...range, ownerAt: recent[owner]?.createdAt ?? null },
        maxJumpBps,
        downsideBps,
        accepts: liveFxAcceptRange({ pair, bounds, references, maxJumpBps, downsideBps }),
      };
    }),
  };
}

/**
 * The jump rule, simplified: more than 10 % from the newest rate of the pair (or none), or from
 * its newest live row (M-1; the owner's rows never stand in for it).
 */
export function fxCodeNeeded(pair: AdminFxSetBody['pair'], rate: string, journal?: Journal) {
  const last = latestRate(pair, journal);
  const live = fxRatesView(journal).find(
    (row) => row.pair === pair && row.source === LIVE_FX_SOURCES[pair],
  );
  const far = (row: AdminFxRate | undefined) =>
    row !== undefined && fxRateMovesMoreThan(pair, row.rate, rate, FX_MAX_JUMP_BPS);
  return last === undefined || far(last) || far(live);
}
