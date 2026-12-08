// The owner's Premium recording (fragment:record run 2026-12-07T19-56-07-551Z, format 6, staged +
// sanitized, no TON sent; the raw files were never read). These are the RESPONSE BODIES of
// searchPremiumGiftRecipient (months=3), initGiftPremiumRequest (months=3, payment_method=ton) and
// getGiftPremiumLink with exactly the recorded keys and value types. Every value that identifies
// anyone or anything real is SYNTHETIC: the request id, the recipient handle, names, photos, the
// init's display texts (redacted in the staging), the sender wallet and the payload. Kept as
// recorded: the init amount ("15.11"), the link amount ("15110000000"), the confirm method, the
// ~120 s link lifetime and Fragment's Premium payee (a public address).
//
// Recorded facts the parse layer relies on (docs/suppliers/fragment.md §6):
// - the search answer is the Stars one; an account that ALREADY HAS Premium is answered exactly
//   like any other (no "has Premium" key), and its init succeeds: Fragment does not block it;
// - the init answer is the Stars one WITHOUT `to_bot`;
// - the link answer is the Stars one; its payee is Fragment's Premium address, not the Stars one;
// - the payload comment's form (summary.linkPayloads.premiumGift, 65 bytes):
//   "Telegram Premium for 3 months ??Ref#<OTHER_REF>" — the recorder writes `<OTHER_REF>` for a
//   Ref that is NOT the init's req_id (fragment-record-comment.ts), and the byte count fits an 8-12
//   character Ref, not the 24-character req_id. Owner 2026-12-08: the comment binds by product and
//   count, the Ref is checked by its shape only (ton/ton-comment.ts). See premiumComment below.

/** A synthetic request id of the recorded form (24 URL-safe characters). */
export const RECORDED_PREMIUM_REQ_ID = 'Synth0PremReqId0Of24Char';
/** Fragment's Premium payee as recorded (summary.payAddresses.premiumGift); public. */
export const RECORDED_PREMIUM_PAYEE = 'UQBAjaOyi2wGWlk-EDkSabqqnF-MrrwMadnwqrurKpkla4QB';
/** Fragment's Stars payee in the same run (summary.payAddresses.starsGift): ANOTHER account. */
export const RECORDED_STARS_PAYEE = 'UQCFJEP4WZ_mpdo0_kMEmsTgvrMHG7K_tWY16pQhKHwoOtFz';
/** The recording's time (unix s, rounded down) and the Premium link's validUntil, as recorded. */
export const RECORDED_PREMIUM_AT_SEC = 1_796_673_369;
export const RECORDED_PREMIUM_VALID_UNTIL = 1_796_673_489;
/** A synthetic Fragment payment Ref of a recorded length (12 characters), unlike the req_id. */
export const SYNTHETIC_PREMIUM_REF = 'SynthPremRef';
/** The recorded price of 3 months: "15.11" TON in the init, 15 110 000 000 nanotons in the link. */
export const RECORDED_PREMIUM_AMOUNT = '15.11';
export const RECORDED_PREMIUM_AMOUNT_NANO = '15110000000';

export const searchPremiumFound = {
  ok: true,
  found: {
    myself: false,
    recipient: 'synthetic-premium-recipient',
    photo: '<img src="synthetic">',
    name: 'Synthetic Premium Name',
  },
};

/** search-premium-holder.json: an account that already has Premium — the very same shape. */
export const searchPremiumHolderFound = {
  ok: true,
  found: {
    myself: false,
    recipient: 'synthetic-holder-recipient',
    photo: '<img src="synthetic">',
    name: 'Synthetic Holder Name',
  },
};

/** The init answer: the display texts were redacted in the staging, these are synthetic. */
export const initGiftPremium = {
  req_id: RECORDED_PREMIUM_REQ_ID,
  myself: false,
  amount: RECORDED_PREMIUM_AMOUNT,
  item_title: 'Synthetic item title',
  content: '<p class="popup-text">Synthetic content</p>',
  button: 'Synthetic button',
};

/** The link answer; `from` and `payload` are filled in by the test (the payee may be too). */
export function giftPremiumLink(from: string, payload: string, address = RECORDED_PREMIUM_PAYEE) {
  return {
    ok: true,
    transaction: {
      validUntil: RECORDED_PREMIUM_VALID_UNTIL,
      from,
      messages: [{ address, amount: RECORDED_PREMIUM_AMOUNT_NANO, payload }],
    },
    confirm_method: 'confirmReq',
    confirm_params: { id: RECORDED_PREMIUM_REQ_ID },
  };
}

/**
 * The payload comment in the recorded wording, naming `ref`: "Telegram Premium for <N> months",
 * a space, two characters the recorder shows as `??` (a blank line, per the owner's decoded
 * comment), then `Ref#<id>`. The recorded Ref was not the init's req_id (see the header).
 */
export function premiumComment(months: number, ref: string): string {
  return `Telegram Premium for ${String(months)} months \n\nRef#${ref}`;
}
