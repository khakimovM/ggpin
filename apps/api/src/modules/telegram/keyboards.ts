import { LOCALES, type Locale } from '@repo/shared';
import { InlineKeyboard } from 'grammy';
import type { BotContext } from './bot-context';

export const CB_HELP = 'help';
export const CB_LANG_MENU = 'lang:menu';
const LANG_PREFIX = 'lang:';
/**
 * The picker a new account gets on its first /start. Its choice is the first one: the closed beta
 * note follows it once, a later /lang change does not repeat it (K9).
 */
const LANG_FIRST_PREFIX = 'lang:first:';

export interface KeyboardConfig {
  readonly MINI_APP_URL?: string | undefined;
  readonly TELEGRAM_NEWS_CHANNEL_URL?: string | undefined;
}

export type LangChoice =
  | { readonly kind: 'menu' }
  | { readonly kind: 'set'; readonly locale: Locale; readonly first: boolean };

/** Callback data is client-controlled: accept only the exact values we hand out. */
export function parseLangCallback(data: string): LangChoice | null {
  if (data === CB_LANG_MENU) return { kind: 'menu' };
  const first = data.startsWith(LANG_FIRST_PREFIX);
  if (!first && !data.startsWith(LANG_PREFIX)) return null;
  const value = data.slice((first ? LANG_FIRST_PREFIX : LANG_PREFIX).length);
  const locale = LOCALES.find((l) => l === value);
  return locale === undefined ? null : { kind: 'set', locale, first };
}

/** Shop button; the web_app button exists only when MINI_APP_URL is set (dev without HTTPS). */
export function shopKeyboard(ctx: BotContext, config: KeyboardConfig): InlineKeyboard | undefined {
  if (config.MINI_APP_URL === undefined) return undefined;
  return new InlineKeyboard().webApp(ctx.t('bot.start.buttons.shop'), config.MINI_APP_URL);
}

export function startKeyboard(ctx: BotContext, config: KeyboardConfig): InlineKeyboard {
  const kb = new InlineKeyboard();
  if (config.MINI_APP_URL !== undefined) {
    kb.webApp(ctx.t('bot.start.buttons.shop'), config.MINI_APP_URL).row();
  }
  if (config.TELEGRAM_NEWS_CHANNEL_URL !== undefined) {
    kb.url(ctx.t('bot.start.buttons.news'), config.TELEGRAM_NEWS_CHANNEL_URL).row();
  }
  return kb
    .text(ctx.t('bot.start.buttons.help'), CB_HELP)
    .text(ctx.t('bot.start.buttons.language'), CB_LANG_MENU);
}

/**
 * Always shows both languages by their own names, whatever the user's locale is. `first`: the
 * picker of a new account's first /start (its callback says so).
 */
export function languageKeyboard(
  ctx: BotContext,
  options: { first?: boolean } = {},
): InlineKeyboard {
  const kb = new InlineKeyboard();
  const prefix = options.first === true ? LANG_FIRST_PREFIX : LANG_PREFIX;
  for (const locale of LOCALES) {
    kb.text(ctx.t(`bot.lang.options.${locale}`), `${prefix}${locale}`);
  }
  return kb;
}
