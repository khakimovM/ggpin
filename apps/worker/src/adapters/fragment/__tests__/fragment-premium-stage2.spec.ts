import { Logger } from '@nestjs/common';
import { Cell } from '@ton/core';
import { judgePrepared, tonInstructionOf } from '../../../fulfillment/fulfill-steps';
import {
  RECORDED_PREMIUM_REQ_ID,
  RECORDED_PREMIUM_VALID_UNTIL,
  SYNTHETIC_PREMIUM_REF,
  giftPremiumLink,
  searchPremiumFound,
  searchPremiumHolderFound,
  searchPremiumRefused,
} from '../__fixtures__/fragment-premium-recorded';
import { accessDenied, searchNobodyFound } from '../__fixtures__/fragment-stars-recorded';
import {
  HOT_WALLET,
  NO_SIGNAL,
  PREMIUM,
  buildAdapter,
  commentBoc,
  premiumContext,
  prepareContext,
} from './fragment-adapter.fakes';
import {
  PREMIUM_PAYEE_RAW,
  STARS_PAYEE_RAW,
  buildRecordedAdapter,
  premiumPayload,
} from './premium-recorded.fakes';

// A Premium order end to end through the REAL parse layer on the recorded answers (2026-12-07):
// the recipient check, prepare's search -> init -> link, every rule of the payment comment and the
// payee allowlist, and the core's judgePrepared on the READY instruction (SA I-3). Nothing here
// signs or sends: the TON module is not involved.

const STORED = searchPremiumFound.found.recipient;
/** A Premium order of `months` for the recorded recipient. */
const order = (months = 3) => {
  const context = premiumContext(months);
  return { ...context, recipient: { ...context.recipient, providerRef: STORED } };
};

describe('Premium recipient check on the recorded search', () => {
  it('FOUND with the handle and the name; Fragment was asked for 3 months', async () => {
    const built = buildRecordedAdapter();
    await expect(
      built.adapter.validateRecipient(PREMIUM, { username: 'synthetic_user' }, NO_SIGNAL),
    ).resolves.toEqual({
      status: 'FOUND',
      providerRef: STORED,
      displayName: 'Synthetic Premium Name',
    });
    expect(built.api.methods).toEqual(['searchPremiumGiftRecipient']);
  });

  it('an account Fragment refuses because it has Premium: REFUSED HAS_PREMIUM, no latch', async () => {
    const built = buildRecordedAdapter();
    built.api.bodies.set('searchPremiumGiftRecipient', searchPremiumRefused);
    await expect(
      built.adapter.validateRecipient(PREMIUM, { username: 'synthetic_holder' }, NO_SIGNAL),
    ).resolves.toEqual({ status: 'REFUSED', reason: 'HAS_PREMIUM' });
    expect(built.latches).toEqual([]);
  });

  it('the same refusal for a paid order: RECIPIENT_REFUSED before anything is asked to pay', async () => {
    const built = buildRecordedAdapter();
    built.api.bodies.set('searchPremiumGiftRecipient', searchPremiumRefused);
    await expect(built.adapter.prepare(order(3))).resolves.toEqual({ status: 'RECIPIENT_REFUSED' });
    expect(built.api.methods).toEqual(['searchPremiumGiftRecipient']);
    expect(built.latches).toEqual([]);
  });

  it('a username nobody has: NOT_FOUND; a paid order is RECIPIENT_GONE before any init', async () => {
    const built = buildRecordedAdapter();
    built.api.bodies.set('searchPremiumGiftRecipient', searchNobodyFound);
    await expect(
      built.adapter.validateRecipient(PREMIUM, { username: 'synthetic_nobody' }, NO_SIGNAL),
    ).resolves.toEqual({ status: 'NOT_FOUND' });
    await expect(built.adapter.prepare(order(3))).resolves.toEqual({ status: 'RECIPIENT_GONE' });
    expect(new Set(built.api.methods)).toEqual(new Set(['searchPremiumGiftRecipient']));
    expect(built.latches).toEqual([]);
  });

  it('a holder Fragment does not refuse: FOUND too, no HAS_PREMIUM and no PREMIUM_EXTENDS', async () => {
    // Fragment gives no "has Premium" sign and its init succeeds for such an account: the gift is
    // assumed to extend the subscription, not verified (docs/suppliers/fragment.md §6).
    const built = buildRecordedAdapter();
    built.api.bodies.set('searchPremiumGiftRecipient', searchPremiumHolderFound);
    await expect(
      built.adapter.validateRecipient(PREMIUM, { username: 'synthetic_holder' }, NO_SIGNAL),
    ).resolves.toEqual({
      status: 'FOUND',
      providerRef: 'synthetic-holder-recipient',
      displayName: 'Synthetic Holder Name',
    });
  });

  it('a denied search: UNAVAILABLE, never counted, no latch; the log says why, not who', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const built = buildRecordedAdapter();
    built.api.bodies.set('searchPremiumGiftRecipient', accessDenied);
    await expect(
      built.adapter.validateRecipient(PREMIUM, { username: 'synthetic_user' }, NO_SIGNAL),
    ).resolves.toEqual({ status: 'UNAVAILABLE' });
    expect(built.latches).toEqual([]);
    expect(warn.mock.calls).toEqual([['fragment check: no answer (DENIED)']]);
    warn.mockRestore();
  });
});

describe('Premium prepare on the recorded answers', () => {
  it('READY: the TON instruction to the Premium payee, and judgePrepared lets it SEND (SA I-3)', async () => {
    const built = buildRecordedAdapter();
    const result = await built.adapter.prepare(order(3));
    if (result.status !== 'READY') throw new Error(`expected READY, got ${result.status}`);
    expect(built.api.methods).toEqual([
      'searchPremiumGiftRecipient',
      'initGiftPremiumRequest',
      'getGiftPremiumLink',
    ]);
    const payloadBoc = premiumPayload(3);
    const payloadHash = Cell.fromBase64(payloadBoc).hash().toString('hex');
    expect(result.prepared).toMatchObject({
      adapter: 'FRAGMENT',
      costCurrency: 'TON',
      costMinor: 15_110_000_000n,
      externalRef: null,
    });
    expect(result.prepared.request).toEqual({
      fragment: {
        product: 'PREMIUM',
        reqId: RECORDED_PREMIUM_REQ_ID,
        months: 3,
        ref: SYNTHETIC_PREMIUM_REF,
        refKey: SYNTHETIC_PREMIUM_REF.toLowerCase(),
        payloadHash,
      },
      ton: {
        toAddress: PREMIUM_PAYEE_RAW,
        amountNano: '15110000000',
        payloadBoc,
        linkValidUntilSec: RECORDED_PREMIUM_VALID_UNTIL,
      },
    });
    expect(tonInstructionOf(result.prepared.request)).not.toBeNull();
    const cost = { costCurrency: 'TON' as const, costMinor: 15_000_000_000n };
    const both = {
      supplierMaxPerOrderMicroUsdt: 0n,
      payAddresses: new Set([STARS_PAYEE_RAW, PREMIUM_PAYEE_RAW]),
    };
    expect(
      judgePrepared({ ...cost, maxCostMinor: 15_200_000_000n }, result.prepared, both),
    ).toEqual({ kind: 'SEND' });
    // The core's own line: a list without the Premium payee holds before any SENDING row.
    const starsOnly = { ...both, payAddresses: new Set([STARS_PAYEE_RAW]) };
    expect(
      judgePrepared({ ...cost, maxCostMinor: 15_200_000_000n }, result.prepared, starsOnly),
    ).toMatchObject({ kind: 'HOLD', reason: 'ADAPTER_ERROR' });
    // A cost above the order's ceiling is held, never paid at a loss (rules/45).
    expect(
      judgePrepared({ ...cost, maxCostMinor: 15_109_999_999n }, result.prepared, both),
    ).toMatchObject({ kind: 'HOLD', reason: 'PRICE_ABOVE_MAX' });
  });

  it('the same order prepared twice asks again and gives the same instruction (idempotent)', async () => {
    const built = buildRecordedAdapter();
    const first = await built.adapter.prepare(order(3));
    const second = await built.adapter.prepare(order(3));
    expect(second).toEqual(first);
  });

  it('the comment names other months than the order: REFUSED UNITS (held), no latch', async () => {
    const built = buildRecordedAdapter();
    built.api.setLink({ payload: premiumPayload(6) });
    await expect(built.adapter.prepare(order(3))).resolves.toEqual({
      status: 'REFUSED',
      reason: 'the payment comment names another count than the order',
      code: 'UNITS',
    });
    expect(built.latches).toEqual([]);
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it('a comment that is not the recorded Premium form: SHAPE (latched), nothing paid', async () => {
    const built = buildRecordedAdapter();
    built.api.setLink({
      payload: commentBoc(`50 Telegram Stars \n\nRef#${RECORDED_PREMIUM_REQ_ID}`),
    });
    await expect(built.adapter.prepare(order(3))).rejects.toThrow('ADAPTER_DOWN');
    expect(built.latches).toEqual(['SHAPE']);
  });

  it('the recorded form: the Ref is NOT the req_id and is paid (owner 2026-12-08), Ref kept', async () => {
    // summary.linkPayloads.premiumGift recorded `Ref#<OTHER_REF>`: the real Ref is Fragment's own.
    const built = buildRecordedAdapter();
    built.api.setLink({ payload: premiumPayload(3, 'OtherRef0001') });
    const result = await built.adapter.prepare(order(3));
    expect(result).toMatchObject({
      status: 'READY',
      prepared: { request: { fragment: { reqId: RECORDED_PREMIUM_REQ_ID, ref: 'OtherRef0001' } } },
    });
    expect(built.latches).toEqual([]);
  });

  it.each([
    ['no Ref', 'Telegram Premium for 3 months'],
    ['a Ref of unsafe characters', 'Telegram Premium for 3 months \n\nRef#ab.cd!'],
    ['a Ref of 3 characters', 'Telegram Premium for 3 months \n\nRef#abc'],
  ])('%s: SHAPE (latched), nothing paid', async (_, text) => {
    const built = buildRecordedAdapter();
    built.api.setLink({ payload: commentBoc(text) });
    await expect(built.adapter.prepare(order(3))).rejects.toThrow('ADAPTER_DOWN');
    expect(built.latches).toEqual(['SHAPE']);
  });

  it('the confirm id is not our init req_id: SHAPE (the link is not ours)', async () => {
    const built = buildRecordedAdapter();
    const link = giftPremiumLink(HOT_WALLET, premiumPayload());
    built.api.bodies.set('getGiftPremiumLink', {
      ...link,
      confirm_params: { id: 'AnotherReqId0Of24Chars00' },
    });
    await expect(built.adapter.prepare(order(3))).rejects.toThrow('ADAPTER_DOWN');
    expect(built.latches).toEqual(['SHAPE']);
  });

  it('the link amount differs from the init price: REFUSED AMOUNT_MISMATCH (held)', async () => {
    const built = buildRecordedAdapter();
    built.api.setLink({ amount: '15110000001' });
    await expect(built.adapter.prepare(order(3))).resolves.toMatchObject({
      status: 'REFUSED',
      code: 'AMOUNT_MISMATCH',
    });
    expect(built.latches).toEqual([]);
  });

  it('a denied init: this order is held (REFUSED without a code), the adapter stays UP', async () => {
    const built = buildRecordedAdapter();
    built.api.bodies.set('initGiftPremiumRequest', accessDenied);
    await expect(built.adapter.prepare(order(3))).resolves.toEqual({
      status: 'REFUSED',
      reason: 'fragment answered an error we do not know',
    });
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it('another recipient on the search again: RECIPIENT_CHANGED (FAILED + REFUND), no init', async () => {
    const built = buildRecordedAdapter();
    built.api.bodies.set('searchPremiumGiftRecipient', searchPremiumHolderFound);
    await expect(built.adapter.prepare(order(3))).resolves.toEqual({
      status: 'RECIPIENT_CHANGED',
    });
    expect(built.api.methods).toEqual(['searchPremiumGiftRecipient']);
  });
});

describe('SA I-3 b: FRAGMENT_PAY_ADDRESSES must list BOTH recorded payees', () => {
  it('only the Stars payee: the first Premium order is REFUSED PAYEE and the latch shuts Stars too', async () => {
    const built = buildRecordedAdapter([STARS_PAYEE_RAW]);
    await expect(built.adapter.prepare(order(3))).resolves.toEqual({
      status: 'REFUSED',
      reason: 'the payee is not in FRAGMENT_PAY_ADDRESSES',
      code: 'PAYEE',
    });
    expect(built.latches).toEqual(['PAYEE']);
    await expect(built.adapter.health()).resolves.toBe('DOWN');
    const asked = built.api.methods.length;
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
    expect(built.api.methods).toHaveLength(asked);
  });

  it('the two recorded payees are different accounts', () => {
    expect(PREMIUM_PAYEE_RAW).not.toBe(STARS_PAYEE_RAW);
  });
});

// The real parser verifies Premium since the 2026-12-07 recording (fragment-premium-*.spec.ts);
// the gate itself stays for a product whose answers a parse layer does not verify.
describe('a product whose answers are unverified stays UNAVAILABLE (owner)', () => {
  it('no check, prepare REFUSED PRODUCT, nothing asked', async () => {
    const built = buildAdapter();
    built.parser.verifiedKinds.delete('PREMIUM');
    await expect(
      built.adapter.validateRecipient(
        premiumContext(3).product,
        { username: 'synthetic_user' },
        new AbortController().signal,
      ),
    ).resolves.toEqual({ status: 'UNAVAILABLE' });
    await expect(built.adapter.prepare(premiumContext(3))).resolves.toMatchObject({
      status: 'REFUSED',
      code: 'PRODUCT',
    });
    expect(built.api.calls).toHaveLength(0);
  });
});
