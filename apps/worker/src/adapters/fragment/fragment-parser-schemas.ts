import { z } from 'zod';

// Fragment's own JSON, exactly as the owner's recordings show it (fragment:record runs
// 2026-11-30T05-53-39-853Z for Stars and 2026-12-07T19-56-07-551Z for Premium, staged and sanitized;
// docs/suppliers/fragment.md §5, §6). Phase 5 S8 stage 2 (Stars) and its Premium counterpart.
//
// Owner decision 1 (2026-11-30): every answer is a STRICT object of exactly the recorded keys. A key
// we have not seen is SHAPE: on the payment path (search again, init, link) the adapter latches
// DOWN and nothing is paid; on a recipient check it fails that check and is counted
// (fragment-latch.ts). Keys we only DISPLAY or ignore are declared with a loose type (their value
// never decides anything); every key a decision reads has a tight one.
//
// Not recorded, so NOT recognised (they are SHAPE or DENIED until a recording shows them): a
// logged-out or stale-hash answer, a KYC or wallet demand, the answer of confirmReq.
// "Nobody found" and "already has Premium" come as an `{"error"}` with one known sentence each,
// taken from the owner's screens of 2026-12-16 (fragment-parser.ts). The holder recorded on
// 2026-12-07 was the plain FOUND below all the same.

/** Fragment's handle / request id / display text: bounded, never empty. */
const token = z.string().min(1).max(512);
const shown = z.string().max(20_000);

/** `{"ok": true, "found": {...}}` of searchStarsRecipient / searchPremiumGiftRecipient. */
export const SearchFoundSchema = z.strictObject({
  ok: z.literal(true),
  found: z.strictObject({
    myself: z.boolean(),
    recipient: token,
    // Display only (stage 2 fix, SA M-1): an account without a picture is not recorded, so a
    // missing or null photo is accepted; it decides nothing.
    photo: shown.nullable().optional(),
    name: z.string().max(512),
  }),
});

/** `{"req_id", "amount", ...}` of initBuyStarsRequest (Stars, payment_method=ton). */
export const StarsInitSchema = z.strictObject({
  req_id: token,
  myself: z.boolean(),
  to_bot: z.boolean(),
  /** The price in TON, a decimal string ("0.77"); parsed with the shared money module only. */
  amount: z.string().min(1).max(40),
  item_title: shown,
  content: shown,
  button: shown,
});

/**
 * `{"req_id", "amount", ...}` of initGiftPremiumRequest (months, payment_method=ton): the Stars
 * init WITHOUT `to_bot` (recorded 2026-12-07). A `to_bot` here is a key we have not seen: SHAPE.
 */
export const PremiumInitSchema = z.strictObject({
  req_id: token,
  myself: z.boolean(),
  /** The price in TON, a decimal string ("15.11"); parsed with the shared money module only. */
  amount: z.string().min(1).max(40),
  item_title: shown,
  content: shown,
  button: shown,
});

/** A nanoton amount as Fragment writes it in a link: decimal digits only ("770000000"). */
const nanoDigits = z.string().regex(/^[0-9]{1,20}$/);

/** One TON message of a link: exactly these keys — a `stateInit` (or anything else) is SHAPE. */
export const LinkMessageSchema = z.strictObject({
  address: z.string().min(1).max(128),
  amount: nanoDigits,
  payload: z.string().min(1).max(8_192),
});

/** `{"ok": true, "transaction": {...}, "confirm_method": "confirmReq", ...}` of getBuyStarsLink. */
export const LinkSchema = z.strictObject({
  ok: z.literal(true),
  transaction: z.strictObject({
    // Unix seconds, a JSON integer (a string or a fraction is SHAPE).
    validUntil: z.number().int().positive(),
    from: z.string().min(1).max(128),
    // The count rule (exactly one) is the payout's (fragment-payout-link.ts); bounded here.
    messages: z.array(LinkMessageSchema).min(1).max(4),
  }),
  confirm_method: z.literal('confirmReq'),
  confirm_params: z.strictObject({ id: token }),
});

/**
 * Premium's search and link answers (recorded 2026-12-07) have exactly the Stars keys and types:
 * the same strict schemas, named so that a future divergence is one edit here.
 */
export const PremiumSearchFoundSchema = SearchFoundSchema;
export const PremiumLinkSchema = LinkSchema;

/** `{"error": "<text>"}`: a refusal. DENIED (owner decision 2) but for two search sentences (D-111). */
export const ErrorAnswerSchema = z.strictObject({ error: z.string().min(1).max(1_000) });
