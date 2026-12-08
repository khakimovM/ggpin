import { z } from 'zod';
import { telegramIdList } from './telegram-id-list';

/**
 * Closed beta gate (D-73 (12), P11-S13). Part of EnvSchema.
 * - BETA_MODE: `closed` = only the allowlist may create orders and top-up intents (403
 *   BETA_CLOSED for everyone else); `open` = no gate. Required in production (no default: a
 *   forgotten value must not silently open the store); dev and test default to `open`.
 * - BETA_ALLOWLIST_TELEGRAM_IDS: numeric Telegram ids allowed through a closed gate. A closed
 *   gate with an empty list would refuse everyone, owners included: refused at boot.
 */
export const betaEnvShape = {
  BETA_MODE: z.enum(['closed', 'open']).optional(),
  BETA_ALLOWLIST_TELEGRAM_IDS: telegramIdList,
} as const;

export type BetaMode = 'closed' | 'open';

/** The effective mode: production always has one (betaEnvProblems), elsewhere unset = open. */
export function betaModeOf(env: { readonly BETA_MODE?: BetaMode | undefined }): BetaMode {
  return env.BETA_MODE ?? 'open';
}

/** Boot problems on the raw (blank-stripped) env; names only, never values. */
export function betaEnvProblems(clean: Readonly<Record<string, string | undefined>>): string[] {
  const problems: string[] = [];
  if (clean['NODE_ENV'] === 'production' && clean['BETA_MODE'] === undefined) {
    problems.push(
      'BETA_MODE: is required in production ("closed" for the closed beta, "open" after launch)',
    );
  }
  if (clean['BETA_MODE'] === 'closed') {
    const raw = clean['BETA_ALLOWLIST_TELEGRAM_IDS'] ?? '';
    // The parsed list, not the raw string: "," is non-blank text but allows nobody.
    const ids = raw.split(',').filter((s) => s.trim() !== '');
    if (ids.length === 0) {
      problems.push(
        'BETA_ALLOWLIST_TELEGRAM_IDS: must list at least one Telegram id when BETA_MODE=closed (otherwise nobody can buy or top up)',
      );
    }
  }
  return problems;
}

export interface BetaGateConfig {
  readonly BETA_MODE?: BetaMode | undefined;
  readonly BETA_ALLOWLIST_TELEGRAM_IDS: readonly bigint[];
}

/** May this Telegram account move money in? Always true in `open` mode. */
export function isBetaAllowed(config: BetaGateConfig, telegramId: bigint): boolean {
  if (betaModeOf(config) === 'open') return true;
  return config.BETA_ALLOWLIST_TELEGRAM_IDS.includes(telegramId);
}
