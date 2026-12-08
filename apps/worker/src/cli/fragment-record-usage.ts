// The usage line and the usage error of `fragment:record` (split from fragment-record-args.ts so
// the argument helpers share them without an import cycle). Error messages name options, never
// values: the inputs are a live session and personal data.

export const FRAGMENT_RECORD_USAGE =
  'usage: fragment-record --cookies <file> --username <your @username> --telegram-id <digits> ' +
  '[--confirm-no-payment --wallet <address> --name <your name>] [--name ...] [--phone ...] ' +
  '[--premium-holder <username> --premium-holder-name <their name>] ' +
  '[--premium-holder-name ...] ' +
  '[--gift-recipient <username> --gift-recipient-name <their name>] ' +
  '[--gift-recipient-name ...] [--gift-stars <50..1000000>] [--gift-months <3|6|12>] ' +
  '[--ref-repeat-check] ' +
  '[--recipient-age-check] [--not-found-check] [--out <dir>] [--fixtures <dir>] ' +
  '[--ton-connect <file>] [--redact <file>]';

export class RecordUsageError extends Error {
  constructor(reason: string) {
    super(`${reason}\n${FRAGMENT_RECORD_USAGE}`);
    this.name = 'RecordUsageError';
  }
}

/** A Telegram username, with or without `@` (group 1: without it). */
export const USERNAME_RE = /^@?([A-Za-z][A-Za-z0-9_]{3,31})$/;
