// Vocabulary of the bank-feed pipeline (docs/05-PAYMENTS.md), shared because the API reads what
// the worker writes (heartbeat, review kinds, alerts); a DB test keeps the Prisma enums in step.
import { z } from 'zod';
import { TASHKENT_UTC_OFFSET_MINUTES } from '../tashkent-time';
import { tgOutboxJobId } from '../tg-outbox';
// The bankfeed role's allowlist (P11-S6): a review's alert is always one bankfeed may queue.
import type { BankfeedNotifyAlert } from '../notify-producers';

export const CARD_BANKS = ['HUMO', 'UZCARD'] as const;
export const CardBankSchema = z.enum(CARD_BANKS);
export type CardBank = z.infer<typeof CardBankSchema>;

/** Which bot a message came from. One bot per bank (D-37 (1)): the source determines the bank. */
export const BANK_FEED_SOURCES = ['HUMO_BOT', 'UZCARD_BOT'] as const;
export const BankFeedSourceSchema = z.enum(BANK_FEED_SOURCES);
export type BankFeedSource = z.infer<typeof BankFeedSourceSchema>;

export const BANK_OF_SOURCE: Readonly<Record<BankFeedSource, CardBank>> = Object.freeze({
  HUMO_BOT: 'HUMO',
  UZCARD_BOT: 'UZCARD',
});

// DRAINING: no new requests are handed out, but those already issued stay payable until their
// own `reservedUntil`; an ordinary retire passes through it (D-37 (6)). RETIRED comes after.
export const TOPUP_CARD_STATUSES = ['VERIFYING', 'ACTIVE', 'FULL', 'DRAINING', 'RETIRED'] as const;
export type TopupCardStatus = (typeof TOPUP_CARD_STATUSES)[number];

export const BANK_PARSE_STATUSES = ['PARSED', 'UNRECOGNIZED', 'REJECTED'] as const;
export type BankParseStatus = (typeof BANK_PARSE_STATUSES)[number];

export const BANK_DIRECTIONS = ['CREDIT', 'DEBIT'] as const;
export type BankDirection = (typeof BANK_DIRECTIONS)[number];

/** Balance-chain verdict of one message against the previous one on the same card. */
export const CHAIN_STATUSES = ['FIRST', 'OK', 'BREAK', 'NOT_APPLICABLE'] as const;
export type ChainStatus = (typeof CHAIN_STATUSES)[number];

export const BANK_OUTCOMES = ['CREDITED', 'CARD_VERIFIED', 'DEBIT_RECORDED', 'REVIEW'] as const;
export type BankOutcome = (typeof BANK_OUTCOMES)[number];

/**
 * Why a message was NOT credited automatically and waits for the owner. Anything the worker
 * cannot prove is unambiguous ends here: an unrecognised message never becomes money.
 */
export const REVIEW_KINDS = [
  'UNRECOGNIZED',
  'REJECTED',
  'CARD_UNKNOWN',
  'CARD_RETIRED',
  'CHAIN_BREAK',
  'AUTO_CREDIT_PAUSED',
  'NO_MATCH',
  'AMBIGUOUS',
  'DUPLICATE',
  'TIME_SKEW',
  // Money for an intent the user cancelled: never credited automatically (D-37 (5)).
  'CANCELLED_LATE',
  // Crediting would push the user over a daily cap (D-37 (7)); the note says which one.
  'DAILY_LIMIT',
  // A DEBIT equal to a recently credited payment: the bank may have taken the money back.
  'POSSIBLE_REVERSAL',
  // The matched user is blocked.
  'USER_BLOCKED',
  // Crediting would take the card past its lifetime receive limit (the DB card cap, migration 12;
  // owner 2026-11-29): the matcher checks the same sum first. A late payment too.
  'CARD_LIMIT',
] as const;
export const PaymentReviewKindSchema = z.enum(REVIEW_KINDS);
export type PaymentReviewKind = z.infer<typeof PaymentReviewKindSchema>;

export const PAYMENT_REVIEW_STATUSES = ['OPEN', 'RESOLVED'] as const;
export type PaymentReviewStatus = (typeof PAYMENT_REVIEW_STATUSES)[number];

export const PAYMENT_REVIEW_RESOLUTIONS = [
  'CREDITED_USER',
  'IGNORED',
  'RETURNED_OFFLINE',
  'CHAIN_ACCEPTED',
] as const;
export type PaymentReviewResolution = (typeof PAYMENT_REVIEW_RESOLUTIONS)[number];

/**
 * Owner-alert kinds. Each one is the tail of an i18n key `alerts.bankFeed.<kind>`; the
 * review kinds map onto their alert in `REVIEW_ALERT` (an UNRECOGNIZED review on a card with
 * one of the notes in `NOTE_ALERT` raises that alert instead, see `reviewAlertOf`), the rest
 * are operational events.
 */
export const ALERT_KINDS = [
  'unrecognized',
  'titleUnknown',
  'integrityAnomaly',
  'foreignChat',
  'processingFailed',
  'amountReallocated',
  'lateStored',
  'manualCreditSeen',
  'rejected',
  'edited',
  'cardUnknown',
  'cardRetired',
  'chainBreak',
  'autoCreditPaused',
  'noMatch',
  'ambiguous',
  'duplicate',
  'timeSkew',
  'cancelledLate',
  'dailyLimit',
  'cardLimit',
  'possibleReversal',
  'userBlocked',
  'debit',
  'cardSilent',
  'cardDraining',
  'cardDrained',
  'adminAction',
  'cardVerified',
  'cardNearLimit',
  'cardFull',
  'cardReservedHigh',
  'lateOverLimit',
  'listenerDown',
  'sessionRevoked',
  'newAuthorization',
  'authorizationsBaseline',
  'listenerStopped',
  'bankChatAnomaly',
  'accountBound',
  'reconcileOk',
  'reconcileMismatch',
  'reconcileFailed',
  'walletFrozen',
  'limitCheckFailed',
  'messageStuck',
  'effectsFailed',
] as const;
export const BankFeedAlertKindSchema = z.enum(ALERT_KINDS);
export type BankFeedAlertKind = z.infer<typeof BankFeedAlertKindSchema>;

/** The alert a review of each kind raises. Record<..> makes a new kind without one a compile error. */
export const REVIEW_ALERT: Readonly<Record<PaymentReviewKind, BankfeedNotifyAlert>> = Object.freeze(
  {
    UNRECOGNIZED: 'unrecognized',
    REJECTED: 'rejected',
    CARD_UNKNOWN: 'cardUnknown',
    CARD_RETIRED: 'cardRetired',
    CHAIN_BREAK: 'chainBreak',
    AUTO_CREDIT_PAUSED: 'autoCreditPaused',
    NO_MATCH: 'noMatch',
    AMBIGUOUS: 'ambiguous',
    DUPLICATE: 'duplicate',
    TIME_SKEW: 'timeSkew',
    CANCELLED_LATE: 'cancelledLate',
    DAILY_LIMIT: 'dailyLimit',
    POSSIBLE_REVERSAL: 'possibleReversal',
    USER_BLOCKED: 'userBlocked',
    CARD_LIMIT: 'cardLimit',
  },
);

// Reviews whose note says more than their kind: the alert names the card (and the amount or code).
const NOTE_ALERT: Readonly<
  Record<string, { readonly kind: PaymentReviewKind; readonly alert: BankfeedNotifyAlert }>
> = Object.freeze({
  TITLE_UNKNOWN: { kind: 'UNRECOGNIZED', alert: 'titleUnknown' },
  SENDER_MISMATCH: { kind: 'UNRECOGNIZED', alert: 'integrityAnomaly' },
  TEXT_HASH_MISMATCH: { kind: 'UNRECOGNIZED', alert: 'integrityAnomaly' },
  PROCESSING_FAILED: { kind: 'UNRECOGNIZED', alert: 'processingFailed' },
  AMOUNT_REALLOCATED: { kind: 'AMBIGUOUS', alert: 'amountReallocated' },
  LATE_STORED: { kind: 'AMBIGUOUS', alert: 'lateStored' },
  MANUAL_CREDIT_SEEN: { kind: 'AMBIGUOUS', alert: 'manualCreditSeen' },
});

/**
 * The alert of one review: by kind, except a review ON A CARD whose (kind, note) is in
 * NOTE_ALERT. Those alerts name the card, so a card-less review keeps the generic one.
 */
export function reviewAlertOf(
  kind: PaymentReviewKind,
  note: string | null,
  onCard: boolean,
): BankfeedNotifyAlert {
  const byNote = note === null ? undefined : NOTE_ALERT[note];
  return onCard && byNote !== undefined && byNote.kind === kind ? byNote.alert : REVIEW_ALERT[kind];
}

// Split out to keep this file small (S9 n2); re-exported so the barrel stays as it is.
export { BANK_FEED_ALERT_PARAMS } from './bank-feed-alert-params';

/**
 * Why the worker paused auto-credit on EVERY live card (D-52 r2, review M-A): a new
 * authorization of the working account, an empty authorization baseline, or a bank-chat anomaly.
 * Each pause writes a SYSTEM `CARD_PAUSE` AuditLog row per card (`reason` = this code), so
 * review:accept-chain keeps the card paused and only card:resume (CARD_RESUME) lifts it; while
 * such a pause is open on a live card, card:add creates new cards paused (D2).
 */
export const SECURITY_PAUSE_REASONS = [
  'NEW_AUTHORIZATION',
  'AUTH_BASELINE',
  'BANK_CHAT_ANOMALY',
] as const;
export type SecurityPauseReason = (typeof SECURITY_PAUSE_REASONS)[number];

/** The AuditLog shape of a security pause (`reason` = SecurityPauseReason, `after.ref` = alert refId). */
export const SECURITY_PAUSE_AUDIT = {
  actorType: 'SYSTEM',
  action: 'CARD_PAUSE',
  targetType: 'TopupCard',
} as const;

// ---- Tunables shared by the worker (writer) and the API (reader) ----------------------------
export const BANK_FEED_DEFAULTS = {
  POLL_SEC: 20,
  /** Older heartbeat than this means the listener is down: no new top-up intents (503). */
  HEARTBEAT_MAX_AGE_SEC: 120,
  /** Allowed gap between the time printed in the bank message and Telegram's message date. */
  BANK_TIME_SKEW_SEC: 600,
  LEADER_LOCK_TTL_SEC: 30,
  /** A request may only be matched to a message sent up to this long before it was created. */
  INTENT_CLOCK_LEEWAY_SEC: 120,
  /**
   * An active card with no CREDIT for this many DAYTIME hours raises `cardSilent` (once per
   * silent period). Night hours (Asia/Tashkent 00:00-08:00) do not count: nobody pays then.
   */
  SILENCE_ALERT_HOURS: 6,
  /** A DEBIT equal to a payment credited within this window is a `POSSIBLE_REVERSAL`. */
  REVERSAL_WINDOW_SEC: 7 * 24 * 60 * 60,
} as const;

const NIGHT_END_HOUR = 8;

/**
 * Minutes between two instants that fall outside the night (Asia/Tashkent 00:00-08:00, a fixed
 * UTC+5). Silence is measured in these minutes, so a quiet night never raises `cardSilent`.
 */
export function daytimeMinutesBetween(from: Date, to: Date): number {
  const first = Math.floor(from.getTime() / 60_000);
  const last = Math.floor(to.getTime() / 60_000);
  return last <= first ? 0 : daytimeMinutesBefore(last) - daytimeMinutesBefore(first);
}

// Daytime minutes from the local epoch up to `minute`, in closed form: whole local days count
// (1440 - night) each, the partial day counts what is past the night. O(1), whatever the range.
function daytimeMinutesBefore(minute: number): number {
  const local = minute + TASHKENT_UTC_OFFSET_MINUTES;
  const nightMinutes = NIGHT_END_HOUR * 60;
  const days = Math.floor(local / 1440);
  const intoDay = local - days * 1440;
  return days * (1440 - nightMinutes) + Math.max(0, intoDay - nightMinutes);
}

/** True when a card has been silent for at least `hours` daytime hours since its last CREDIT. */
export function isCardSilent(
  lastCreditAt: Date,
  now: Date,
  hours: number = BANK_FEED_DEFAULTS.SILENCE_ALERT_HOURS,
): boolean {
  return daytimeMinutesBetween(lastCreditAt, now) >= hours * 60;
}

// Pay-link capability token (docs/04, D-39): 32 random bytes as unpadded base64url.
export const PAY_TOKEN_LENGTH = 43;
export const PAY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Header the pay page sends its token in, so it never lands in an API access log. */
export const PAY_TOKEN_HEADER = 'x-pay-token';

/** The `bank-message` job id: one BullMQ job per stored message, so a re-poll never double-enqueues. */
export function bankMessageJobId(bankMessageId: string): string {
  return tgOutboxJobId('bm', bankMessageId);
}
