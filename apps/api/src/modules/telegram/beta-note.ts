import { BRAND } from '@repo/shared';
import { isBetaAllowed, type BetaMode } from '../../config/beta-env';
import type { BotContext } from './bot-context';

/** The closed beta settings the bot reads (D-73 (12)); unset = open, like the API gate. */
export interface BotBetaConfig {
  readonly BETA_MODE?: BetaMode | undefined;
  readonly BETA_ALLOWLIST_TELEGRAM_IDS?: readonly bigint[] | undefined;
}

/**
 * Should the bot tell this account that buying and top-ups are closed? The same rule as the
 * API's BetaGateGuard: the bot moves no money itself (the shop button opens the Mini App, whose
 * POST /orders and POST /payments/intents are gated), it only explains the 403 in advance.
 */
export function betaClosedFor(config: BotBetaConfig, telegramId: bigint): boolean {
  return !isBetaAllowed(
    {
      BETA_MODE: config.BETA_MODE,
      BETA_ALLOWLIST_TELEGRAM_IDS: config.BETA_ALLOWLIST_TELEGRAM_IDS ?? [],
    },
    telegramId,
  );
}

/**
 * The closed beta note in the user's language. The brand comes from the one place it is written
 * (`BRAND`, D-10), never from the catalog text.
 */
export function betaClosedText(ctx: Pick<BotContext, 't'>): string {
  return ctx.t('bot.beta.closed', { brand: BRAND.name });
}
