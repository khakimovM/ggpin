import type { Locale, TgInlineKeyboard } from '@repo/shared';
import { escapeHtml } from '../../../common/i18n/html';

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
  /** The owner's https button; null when the broadcast has none. */
  readonly replyMarkup: TgInlineKeyboard | null;
}

/**
 * One broadcast message in the recipient's language (docs/07 «Rassilka»). The owner writes plain
 * text: it is escaped, so `<b>` or `<a href>` typed in the panel shows as text and can never become
 * markup or a hidden link. Under it only the owner's button, if any: no opt-out button (owner
 * decision 2026-12-13, D-106).
 */
export function renderBroadcast(content: BroadcastContent, locale: Locale): RenderedBroadcast {
  const text = locale === 'ru' ? content.textRu : content.textUz;
  const buttonText = locale === 'ru' ? content.buttonTextRu : content.buttonTextUz;
  const replyMarkup =
    buttonText !== null && content.buttonUrl !== null
      ? { inline_keyboard: [[{ text: buttonText, url: content.buttonUrl }]] }
      : null;
  return { html: escapeHtml(text), replyMarkup };
}
