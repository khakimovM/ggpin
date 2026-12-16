// The owner's first fragment:record run (2026-11-30T05-53-39-853Z, staged + sanitized; the raw
// files were never read). These are the RESPONSE BODIES with exactly the recorded keys and value
// types; every value that identifies anyone or anything real is SYNTHETIC: the request id, the
// recipient handle, names, photos, the pay address (the simulator's keyless placeholder), the
// sender wallet and the payload (redacted in the staging; tests put a synthetic comment in).
// The amounts ("0.77" / "770000000"), the confirm method and the ~120 s link lifetime are the
// recorded ones.

/** A synthetic request id of the recorded form (24 URL-safe characters). */
export const RECORDED_REQ_ID = 'Synth0ReqId0Of24Chars0Ab';
/** The recorded link lifetime: validUntil − the recording's time, rounded (seconds). */
export const RECORDED_LINK_LIFETIME_SEC = 119;
/** The recording's time (unix s) and the link's validUntil, as recorded. */
export const RECORDED_AT_SEC = 1_796_018_022;
export const RECORDED_VALID_UNTIL = 1_796_018_142;

export const searchStarsFound = {
  ok: true,
  found: {
    myself: true,
    recipient: 'synthetic-recipient-handle',
    photo: '<img src="synthetic">',
    name: 'Synthetic Name',
  },
};

export const initBuyStars = {
  req_id: RECORDED_REQ_ID,
  myself: true,
  to_bot: false,
  amount: '0.77',
  item_title: '<svg class="icon icon-telegram-stars"></svg> 50',
  content: '<p class="popup-text">Do you want to buy 50 <b>Telegram Stars</b>?</p>',
  button: 'Buy Stars for Synthetic Name',
};

/** The link answer; `address`, `from` and `payload` are filled in by the test. */
export function buyStarsLink(address: string, from: string, payload: string) {
  return {
    ok: true,
    transaction: {
      validUntil: RECORDED_VALID_UNTIL,
      from,
      messages: [{ address, amount: '770000000', payload }],
    },
    confirm_method: 'confirmReq',
    confirm_params: { id: RECORDED_REQ_ID },
  };
}

/** initGiftPremiumRequest sent without payment_method=ton (recordings of 2026-11-30 and 2026-12-07). */
export const accessDenied = { error: 'Access denied' };

/**
 * The search of a username no account has, Stars and Premium alike: the sentence as the owner saw it
 * on fragment.com on 2026-12-16 (a screen, not a fragment:record file).
 */
export const searchNobodyFound = { error: 'No Telegram users found.' };
