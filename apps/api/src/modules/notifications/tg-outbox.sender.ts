import type { TgInlineKeyboard, TgOutboxJob } from '@repo/shared';

/** DI token for the outbox transport. Tests bind a fake so nothing reaches api.telegram.org. */
export const TG_OUTBOX_SENDER = Symbol('TG_OUTBOX_SENDER');

/** The picture of a broadcast: Telegram's file_id once known, else the stored bytes (D-106). */
export type BroadcastPhoto =
  | { readonly kind: 'fileId'; readonly fileId: string }
  | { readonly kind: 'bytes'; readonly bytes: Uint8Array; readonly filename: string };

/** One rendered broadcast message (broadcast-render.ts): escaped HTML and its keyboard, if any. */
export interface BroadcastMessage {
  readonly chatId: string;
  readonly html: string;
  readonly replyMarkup: TgInlineKeyboard | null;
  readonly photo: BroadcastPhoto | null;
}

export interface BroadcastSent {
  /** The file_id of the photo Telegram stored (largest size); null for a text message. */
  readonly photoFileId: string | null;
}

/**
 * How a validated outbox message leaves the process. Implementations throw grammY's
 * `GrammyError` / `HttpError` unchanged: the consumer maps them to retry decisions.
 * `sendBroadcast` is on the same transport (one DI token), so every test fake of the outbox also
 * stands in for broadcasts and nothing reaches Telegram from a test.
 */
export interface TgOutboxSender {
  send(job: TgOutboxJob): Promise<void>;
  sendBroadcast(message: BroadcastMessage): Promise<BroadcastSent>;
}
