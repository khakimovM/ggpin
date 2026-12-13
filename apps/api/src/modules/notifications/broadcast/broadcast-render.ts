import type { Locale, TgInlineKeyboard } from '@repo/shared';
import { escapeHtml } from '../../../common/i18n/html';
import { translate } from '../../../common/i18n/translate';

/** callback_data of the opt-out button under every broadcast (telegram broadcast-optout handler). */
export const CB_BROADCAST_OPT_OUT = 'bc:optout';

/** What a broadcast message is made of (the Broadcast row's content). */
export interface BroadcastContent {
  readonly textUz: string;
  readonly textRu: string;
  readonly buttonTextUz: string | null;
  readonly buttonTextRu: string | null;
  readonly buttonUrl: string | null;
}

export interface RenderedBroadcast {
  /** HTML for `parse_mode: 'HTML'`: the owner's plain text with `& < >` escaped (no markup). */
  readonly html: string;
  readonly replyMarkup: TgInlineKeyboard;
}

/**
 * One broadcast message in the recipient's language (docs/07 «Rassilka»). The owner writes plain
 * text: it is escaped, so `<b>` or `<a href>` typed in the panel shows as text and can never become
 * markup or a hidden link. Under it: the owner's https button (if any), then «Yangiliklarni
 * o‘chirish» (`bot.broadcast.optOut`), always.
 */
export function renderBroadcast(content: BroadcastContent, locale: Locale): RenderedBroadcast {
  const text = locale === 'ru' ? content.textRu : content.textUz;
  const buttonText = locale === 'ru' ? content.buttonTextRu : content.buttonTextUz;
  const rows: TgInlineKeyboard['inline_keyboard'] = [];
  if (buttonText !== null && content.buttonUrl !== null) {
    rows.push([{ text: buttonText, url: content.buttonUrl }]);
  }
  rows.push([
    { text: translate(locale, 'bot.broadcast.optOut'), callback_data: CB_BROADCAST_OPT_OUT },
  ]);
  return { html: escapeHtml(text), replyMarkup: { inline_keyboard: rows } };
}
