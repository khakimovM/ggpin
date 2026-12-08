import type { FragmentProductKind, RecipientNotice } from '@repo/shared';

// The answers of fragment.com's internal API, as the real adapter (phase 5 S8) sees them AFTER the
// parse layer: ggpin's own normalized shapes, not Fragment's JSON. The adapter decides only on
// these, so the mapping to orders (fragment.adapter.ts) is written and tested now, while the
// parse layer — the one place that knows Fragment's field names and error texts — waits for the
// owner's recorded fixtures (TODO(fixtures), phase 2 of S8).
//
// Fail-closed: the parse layer turns anything it does not recognise into FAILED/SHAPE. The adapter
// then latches DOWN (docs/06 "4": an unexpected shape stops the adapter; only orders that have not
// been sent move on), and never reads a guess as an answer.

/**
 * Why a call did not give a usable answer:
 * - SESSION    — Fragment says the session is not logged in / expired (the keep-alive decides the
 *                session's death; the call is "could not tell", never "no").
 * - STALE_HASH — the page `hash` the call carried is no longer accepted: the page is read again
 *                once and the call repeated (docs/suppliers/fragment.md §2).
 * - KYC        — Fragment asks for a verification first: nothing can be bought (HELD + alert).
 * - WALLET     — no TON wallet is connected to the session, or it is not ours (HELD + alert).
 * - BUSY       — a transient refusal (rate limit, a server error): try again later.
 * - DENIED     — a well-formed `{"error": "<text>"}` answer whose text we do not know (stage 2,
 *                owner 2026-11-30 decision 2): on the payment path that ONE order is held before any
 *                value moves and the owner hears; three in a row on different orders close the latch.
 *                On a recipient check it is "could not tell" (UNAVAILABLE).
 * - SHAPE      — the answer is not one we know: the adapter latches DOWN.
 */
export type FragmentFailure =
  'SESSION' | 'STALE_HASH' | 'KYC' | 'WALLET' | 'BUSY' | 'DENIED' | 'SHAPE';

export interface FailedAnswer {
  readonly kind: 'FAILED';
  readonly failure: FragmentFailure;
}

export type SearchAnswer =
  | {
      readonly kind: 'FOUND';
      /** Fragment's own handle of the recipient (the `recipient` value the init call takes). */
      readonly recipient: string;
      readonly displayName: string;
      /** Premium only: the gift extends a running subscription (D-68 (1)). */
      readonly notices: readonly RecipientNotice[];
    }
  | { readonly kind: 'NOT_FOUND' }
  /** Premium only: the account already has Premium and Fragment refuses the gift (D-68 (1)). */
  | { readonly kind: 'HAS_PREMIUM' }
  | FailedAnswer;

export type InitAnswer =
  | {
      readonly kind: 'OK';
      readonly reqId: string;
      /** The price the init answer states, nanotons, when it states one (cross-checked). */
      readonly amountNano: bigint | null;
    }
  | FailedAnswer;

/** One TON message of a payment link: where, how much (nanotons), and the body (BOC, base64). */
export interface PayMessage {
  readonly address: string;
  readonly amountNano: bigint;
  readonly payloadBoc: string;
}

export type LinkAnswer =
  | {
      readonly kind: 'OK';
      /** The link's own validity end (unix seconds), when it states one. */
      readonly validUntilSec: number | null;
      readonly messages: readonly PayMessage[];
      /**
       * The wallet the link is made out for (`transaction.from`, as Fragment writes it), when it
       * states one: compared with our hot wallet before paying (owner decision 4).
       */
      readonly from: string | null;
      /**
       * The request id Fragment will be told about after paying (`confirm_params.id`), when it
       * states one: must be the init's `req_id`.
       */
      readonly confirmId: string | null;
    }
  | FailedAnswer;

/** What the parse layer is given: the HTTP status and the body (already size-bounded). */
export interface RawAnswer {
  readonly status: number;
  readonly body: string;
}

/**
 * The parse layer (phase 2 of S8 implements it from the fixtures). Every function is total: it
 * never throws, an answer it does not recognise is FAILED/SHAPE.
 */
export interface FragmentParser {
  /**
   * False until the parse layer is built from recorded fixtures. While false the real adapter is
   * DOWN (no recipient check, no payment): a guess is never used as an answer.
   */
  readonly verified: boolean;
  /**
   * Whether this product's answers were verified against recordings (stage 2: Stars, recorded
   * 2026-11-30, and Premium, recorded 2026-12-07). A product that is not stays UNAVAILABLE (owner).
   */
  verifiedFor(kind: FragmentProductKind): boolean;
  search(kind: FragmentProductKind, raw: RawAnswer): SearchAnswer;
  init(kind: FragmentProductKind, raw: RawAnswer): InitAnswer;
  link(kind: FragmentProductKind, raw: RawAnswer): LinkAnswer;
  /**
   * Whether a fresh search found the SAME recipient the customer confirmed (`stored`: the handle
   * the recipient check returned). TODO(fixtures): open question 1 of docs/suppliers/fragment.md
   * §9 — whether Fragment's `recipient` value is stable between searches decides this rule.
   */
  sameRecipient(stored: string, fresh: string): boolean;
}

const SHAPE: FailedAnswer = Object.freeze({ kind: 'FAILED', failure: 'SHAPE' });

/**
 * The parse layer until the fixtures arrive (TODO(fixtures)): it recognises nothing, so every
 * answer is SHAPE and `verified` is false. With it the real adapter is registered but DOWN, which
 * behaves exactly like the empty live registry before S8 (HELD NO_ADAPTER, recipient check 503).
 */
export const UNVERIFIED_FRAGMENT_PARSER: FragmentParser = Object.freeze({
  verified: false,
  verifiedFor: (): boolean => false,
  search: (): SearchAnswer => SHAPE,
  init: (): InitAnswer => SHAPE,
  link: (): LinkAnswer => SHAPE,
  sameRecipient: (): boolean => false,
});
