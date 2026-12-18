// The owner's setting of how far the live TON rate may move in 24 h (owner requirement 2026-12-17,
// after D-116): one number, stored append-only in `FxJumpLimit`, written by the admin API and read
// by the worker on every sync. Everything that must follow TON's limit is derived from it: the
// limit of the derived TON_UZS and, through `costMaxJumpBps`, the Fragment cost's. USDT_UZS is not
// adjustable (its one source is the Central Bank).
import { z } from 'zod';
import type { FxPair } from '../money';
import { LIVE_FX_MAX_JUMP_BPS } from './pricing-constants';

/** Hard rails of the setting. The database repeats them (CHECK "FxJumpLimit_maxJumpBps_check"). */
export const TON_JUMP_LIMIT_MIN_BPS = 500;
export const TON_JUMP_LIMIT_MAX_BPS = 3000;
/** No stored row: the limit the code ships with (20%). */
export const TON_JUMP_LIMIT_DEFAULT_BPS: number = LIVE_FX_MAX_JUMP_BPS.TON_USDT;

export const TonJumpLimitBpsSchema = z
  .number()
  .int()
  .min(TON_JUMP_LIMIT_MIN_BPS)
  .max(TON_JUMP_LIMIT_MAX_BPS);

export function isTonJumpLimitBps(value: unknown): value is number {
  return TonJumpLimitBpsSchema.safeParse(value).success;
}

/**
 * The limit a reader falls back to when the stored one is broken or cannot be read: never above
 * the default, and not above the last value it read itself (a limit the owner lowered stays
 * lowered while the database is out of reach).
 */
export function safeTonJumpLimitBps(lastGood: number | null): number {
  return Math.min(lastGood ?? TON_JUMP_LIMIT_DEFAULT_BPS, TON_JUMP_LIMIT_DEFAULT_BPS);
}

/** The JUMP limit of one pair when TON's is `tonBps` (TON_UZS is TON's rate times the dollar's). */
export function liveFxMaxJumpBps(pair: FxPair, tonBps: number): number {
  return pair === 'USDT_UZS' ? LIVE_FX_MAX_JUMP_BPS.USDT_UZS : tonBps;
}
