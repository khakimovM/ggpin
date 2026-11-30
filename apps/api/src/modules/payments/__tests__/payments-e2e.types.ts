// The shapes and small helpers of the payments e2e (split out of payments-e2e.helpers.ts, which
// re-exports them: every suite keeps importing from there).
import { randomBytes } from 'node:crypto';
import type { CardBank, IntentStatus, TopupCardStatus } from '@repo/db';

export interface Envelope {
  readonly success: boolean;
  readonly data?: unknown;
  readonly error?: { readonly code: string; readonly details?: Record<string, unknown> };
}
export interface Reply {
  readonly status: number;
  readonly headers: Record<string, unknown>;
  readonly body: Envelope;
}
export interface TestUser {
  readonly id: string;
  readonly bearer: Record<string, string>;
}
export interface UserOptions {
  /** Account age; default 0 (a new account). */
  readonly ageDays?: number;
  readonly locale?: 'uz' | 'ru';
  readonly firstName?: string;
  readonly username?: string;
}
export interface CardOptions {
  readonly bank?: CardBank;
  readonly status?: TopupCardStatus;
  readonly limitTiyin?: bigint;
  readonly monthlyLimitTiyin?: bigint;
  readonly autoCreditPaused?: boolean;
}
export interface FixtureIntent {
  readonly cardId: string;
  readonly baseTiyin: bigint;
  readonly suffixSom: number;
  readonly status: IntentStatus;
  readonly createdAt: Date;
  readonly reservedUntil: Date;
  readonly paidAt?: Date;
  /** Default createdAt + 30 min. */
  readonly expiresAt?: Date;
}

export const BASE_TIYIN = 2_000_000n; // 20 000 so'm
export const HUGE_LIMIT = 900_000_000_000_000n;
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const createBody = (amountTiyin: bigint = BASE_TIYIN, extra: object = {}) => ({
  provider: 'P2P_CARD',
  amountTiyin: amountTiyin.toString(),
  purpose: 'TOPUP',
  ...extra,
});
export const newKey = (): string => `k_${randomBytes(12).toString('hex')}`;

/** The pay token of a pay link: everything after `#t=`. */
export function tokenOf(redirectUrl: unknown): string {
  const match = /#t=([A-Za-z0-9_-]{43})$/.exec(String(redirectUrl));
  if (match?.[1] === undefined) throw new Error('not a pay link');
  return match[1];
}
