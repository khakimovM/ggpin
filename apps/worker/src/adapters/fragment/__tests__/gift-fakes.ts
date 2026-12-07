import { FAKE, FRAGMENT_PAY_ADDRESS, OWNER_WALLET_RAW } from './fragment-fakes';
import { PREMIUM_PAY_ADDRESS } from './premium-fakes';

// Made-up answers for the --gift-recipient steps of the recorder tests. Every value is fake. The
// Stars shapes follow the sanitized recording 1 (2026-11-30: init with `content`/`button` HTML,
// link with confirm_method), with `myself: false`; the Premium ones stay guesses (Stars-like).

const BOC_HEAD = Buffer.from([0xb5, 0xee, 0x9c, 0x72, 0x41, 0x01]);
const NUL4 = String.fromCharCode(0, 0, 0, 0);

/** Another account that agreed to the gift steps: a third person, never staged in any form. */
export const GIFT = {
  username: 'gift_friend_acc',
  name: 'Sardor Rahimov',
  recipient: `fakeGift${'Opaque'}5544332211`,
  photoUrl: 'https://cdn4.telesco.pe/file/fakeGiftPic0000.jpg',
  starsReqId: 'fakeReqGiftS1',
  premiumReqId: 'fakeReqGiftP1',
};

/** Every gift recipient value, and its parts, in the forms a leak could take. */
export function giftSecretForms(): string[] {
  return [GIFT.username, GIFT.name, 'Sardor', 'Rahimov', GIFT.recipient, 'fakeGiftPic0000'];
}

/** The gift recipient found (myself=false); its name is also echoed under an unknown key. */
export function giftFoundResponse(name: string = GIFT.name): Record<string, unknown> {
  return {
    ok: true,
    found: {
      myself: false,
      recipient: GIFT.recipient,
      photo: `<img src="${GIFT.photoUrl}" width="160" height="160" alt="${name}">`,
      name,
    },
    hint: `${name} (@${GIFT.username})`,
  };
}

/** Recording 1's init shape, for another account: the recipient's name in free text. */
export function giftStarsInitResponse(): Record<string, unknown> {
  return {
    req_id: GIFT.starsReqId,
    myself: false,
    to_bot: false,
    amount: '0.77',
    item_title: '50',
    content:
      `<p class="popup-text">Do you want to buy 50 <b>Telegram Stars</b> for&nbsp;` +
      `<b>${GIFT.name}</b>?</p><div class="preview-sender-name">${FAKE.displayName}</div>`,
    button: `Buy Stars for ${GIFT.name}`,
  };
}

export function giftPremiumInitResponse(): Record<string, unknown> {
  return {
    req_id: GIFT.premiumReqId,
    myself: false,
    amount: '3.75',
    months: 3,
    item_title: 'Telegram Premium for 3 months',
    button: `Gift Telegram Premium to ${GIFT.name}`,
  };
}

/** A BOC-like payload whose comment names the gift recipient (guessed, as for the owner). */
function giftPayload(text: string): string {
  return Buffer.concat([BOC_HEAD, Buffer.from(`${NUL4}${text}`)]).toString('base64');
}

export function giftStarsLinkResponse(): Record<string, unknown> {
  return {
    ok: true,
    transaction: {
      validUntil: 1_900_000_000,
      from: OWNER_WALLET_RAW,
      messages: [
        {
          address: FRAGMENT_PAY_ADDRESS,
          amount: '770000000',
          payload: giftPayload(`50 Telegram Stars for @${GIFT.username}\n\nRef#${GIFT.starsReqId}`),
        },
      ],
    },
    confirm_method: 'confirmReq',
    confirm_params: { id: GIFT.starsReqId },
  };
}

export function giftPremiumLinkResponse(): Record<string, unknown> {
  return {
    ok: true,
    transaction: {
      validUntil: 1_900_000_000,
      from: OWNER_WALLET_RAW,
      messages: [
        {
          address: PREMIUM_PAY_ADDRESS,
          amount: '3750000000',
          payload: giftPayload(
            `Telegram Premium for 3 months for @${GIFT.username}\n\nRef#${GIFT.premiumReqId}`,
          ),
        },
      ],
    },
  };
}
