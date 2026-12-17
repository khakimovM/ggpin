import { describe, expect, it } from 'vitest';
import {
  describeErrorForLog,
  findAuditSecretPaths,
  isAuditSecretKey,
  isSensitiveKey,
  redactAuditJson,
  redactChildBindings,
  redactLogRecord,
  redactSecrets,
  redactSerializedBindings,
  scrubSecretsInText,
  type AuditRedactionView,
} from '../index';

// D-115: whoever reads a gift-card code can spend it. One fake code goes through every output of the
// shared redaction (log records, child bindings, errors, free text, audit JSON) and must be in none.

const CODE = 'FAKE0-CARD1-CODE2';
const PIN = 'FAKEPIN77';

/** The names a code can travel under: the supplier's answer, our row, our order answer. */
const CODE_KEYS = [
  'codes',
  'Codes',
  'pin_code',
  'pinCode',
  'pin-code',
  'pin_codes',
  'pin',
  'voucherCode',
  'voucher_code',
  'voucherCodes',
  'codeEnc',
  'code_enc',
  'giftCode',
  'gift_card_code',
  'cardCode',
  'redeemCode',
  'activation_code',
  'promocode',
  'promocodes',
  'voucher',
  'vouchers',
  'gift_card',
  'giftCards',
  'card_pin',
  'cardpin',
  'voucher_pin',
  'voucherpins',
  'redemption_code',
  'redemptioncode',
  'claim_code',
  'claimcodes',
  'steam_code',
  'steamcode',
  'cdkey',
  'cd_key',
  'CDKeys',
  'serial',
  'redeem_url',
  'redeemUrls',
];

const SUPPLIER_ANSWER = {
  order_id: 'bp-1001',
  status: 'delivered',
  codes: [CODE, `${CODE}-2`],
  pin_code: PIN,
};

const clean = (output: unknown): string => {
  const text = typeof output === 'string' ? output : JSON.stringify(output);
  expect(text).not.toContain(CODE);
  expect(text).not.toContain(PIN);
  return text;
};

const VIEW: AuditRedactionView = {
  ipFull: true,
  bankMessageRaw: true,
  identityFull: true,
  maskIp: (ip) => ip,
  maskTelegramId: (id) => id,
};

describe('gift-card codes in the logs', () => {
  it.each(CODE_KEYS)('%s is hidden in logs and in audit rows', (key) => {
    expect(isSensitiveKey(key)).toBe(true);
    expect(isAuditSecretKey(key)).toBe(true);
    clean(redactSecrets({ [key]: CODE }));
    clean(redactSecrets({ [key]: [CODE] }));
    clean(redactAuditJson({ [key]: { value: CODE } }, VIEW));
  });

  it('keeps what support needs: ids, statuses, error codes', () => {
    const record = {
      code: 'INSUFFICIENT_BALANCE',
      errorCode: 'ECONNREFUSED',
      statusCode: 422,
      voucherId: 'v-1',
      codeLast4: 'ODE2',
      keyVersion: 1,
      orderId: 'o-1',
      pinned: true,
      zipCode: '100000',
      response: { status: 200, body: 'ok' },
      result: 'FAILED',
      cardId: 'c-1',
      giftCardId: 'g-1',
      serialization: 'json',
      steamLogin: 'player',
    };
    expect(redactSecrets(record)).toEqual(record);
    const audit = {
      voucherId: 'v-1',
      giftCardId: 'g-1',
      errorCode: 'X',
      response: 'ok',
      result: 1,
    };
    expect(redactAuditJson(audit, VIEW)).toEqual(audit);
    expect(redactSecrets(SUPPLIER_ANSWER)).toMatchObject({
      order_id: 'bp-1001',
      status: 'delivered',
    });
  });

  it('a supplier answer, our order answer and our row leave no code in any output', () => {
    const shapes = [
      SUPPLIER_ANSWER,
      { response: { data: [SUPPLIER_ANSWER] } },
      { id: 'o-1', voucher: { code: CODE } },
      { vouchers: [{ code: CODE }, { code: PIN }] },
      { voucher: { codeEnc: CODE, codeHash: PIN, keyVersion: 1 } },
    ];
    for (const shape of shapes) {
      clean(redactSecrets(shape));
      clean(redactLogRecord({ msg: 'bought', shape }, new Set()));
      clean(redactAuditJson(shape, VIEW));
      clean(scrubSecretsInText(`supplier said ${JSON.stringify(shape)}`));
      clean(scrubSecretsInText(JSON.stringify(shape, null, 2)));
    }
  });

  it('child bindings and error fields are covered as well', () => {
    const chindings = Symbol('chindings');
    const child = { [chindings]: `,"voucherCode":"${CODE}","codes":["${CODE}"]` };
    redactChildBindings(child, chindings);
    clean(child[chindings]);
    clean(redactSerializedBindings(`,"pin_code":"${PIN}"`));
    const error = Object.assign(new Error(`rejected: pin_code=${PIN} voucherCode: ${CODE}`), {
      response: SUPPLIER_ANSWER,
    });
    clean(redactSecrets(error));
    clean(redactSecrets({ err: new Error('outer', { cause: error }) }));
    clean(describeErrorForLog(error));
  });

  it('the audit check reports every place a code sits', () => {
    expect(findAuditSecretPaths({ after: SUPPLIER_ANSWER }).sort()).toEqual([
      '$.after.codes',
      '$.after.pin_code',
    ]);
    expect(findAuditSecretPaths({ voucher: { code: CODE } })).toEqual(['$.voucher']);
  });
});
