import { Cell } from '@ton/core';
import { judgePrepared } from '../../../fulfillment/fulfill-steps';
import { linkMinValiditySec } from '../../../ton/ton-tokens';
import { RECORDED_FRAGMENT_PARSER } from '../fragment-parser';
import { FragmentAdapter } from '../fragment.adapter';
import {
  RECORDED_PREMIUM_HALF_AMOUNT,
  RECORDED_PREMIUM_HALF_AMOUNT_NANO,
  RECORDED_PREMIUM_HALF_VALID_UNTIL,
  RECORDED_PREMIUM_PAYEE,
  RECORDED_PREMIUM_REQ_ID,
  RECORDED_PREMIUM_YEAR_AMOUNT,
  RECORDED_PREMIUM_YEAR_AMOUNT_NANO,
  RECORDED_PREMIUM_YEAR_VALID_UNTIL,
  SYNTHETIC_HALF_REF,
  SYNTHETIC_YEAR_REF,
  initGiftPremium,
  searchPremiumFound,
} from '../__fixtures__/fragment-premium-recorded';
import { HOT_WALLET, premiumContext } from './fragment-adapter.fakes';
import {
  PREMIUM_PAYEE_RAW,
  RecordedApi,
  STARS_PAYEE_RAW,
  premiumPayload,
} from './premium-recorded.fakes';

// premfix SA I-3 (2026-12-07), Premium in launch scope: the 6- and 12-month terms READY through
// the REAL parse layer and the core's judgePrepared, on records 3 and 4 (2026-12-09, format 7, no
// TON sent). Kept as recorded: the init amount, the link amount, validUntil, the Premium payee and
// the comment form ("for 6 months", "for 1 year"); the Refs are the fixture's synthetic ones and the
// init's display texts and req_id are the 2026-12-07 fixture's (their keys and types are the
// recorded ones). The adapter's clock is the run's time: validUntil was 120 s after it (fixture).

const RECORDED_LINK_LIFETIME_SEC = 120;
const STORED = searchPremiumFound.found.recipient;

interface Term {
  readonly months: 6 | 12;
  readonly ref: string;
  readonly amount: string;
  readonly amountNano: string;
  readonly validUntil: number;
}

const TERMS: readonly (readonly [string, Term])[] = [
  [
    'record 4: 6 months',
    {
      months: 6,
      ref: SYNTHETIC_HALF_REF,
      amount: RECORDED_PREMIUM_HALF_AMOUNT,
      amountNano: RECORDED_PREMIUM_HALF_AMOUNT_NANO,
      validUntil: RECORDED_PREMIUM_HALF_VALID_UNTIL,
    },
  ],
  [
    'record 3: 12 months ("1 year")',
    {
      months: 12,
      ref: SYNTHETIC_YEAR_REF,
      amount: RECORDED_PREMIUM_YEAR_AMOUNT,
      amountNano: RECORDED_PREMIUM_YEAR_AMOUNT_NANO,
      validUntil: RECORDED_PREMIUM_YEAR_VALID_UNTIL,
    },
  ],
];

/** The real adapter on the recorded bodies of one term, at that run's time. */
function build(term: Term) {
  const api = new RecordedApi();
  api.bodies.set('initGiftPremiumRequest', { ...initGiftPremium, amount: term.amount });
  api.bodies.set('getGiftPremiumLink', {
    ok: true,
    transaction: {
      validUntil: term.validUntil,
      from: HOT_WALLET,
      messages: [
        {
          address: RECORDED_PREMIUM_PAYEE,
          amount: term.amountNano,
          payload: premiumPayload(term.months, term.ref),
        },
      ],
    },
    confirm_method: 'confirmReq',
    confirm_params: { id: RECORDED_PREMIUM_REQ_ID },
  });
  const latches: unknown[] = [];
  const adapter = new FragmentAdapter({
    client: api,
    parser: RECORDED_FRAGMENT_PARSER,
    sessionHealth: () => Promise.resolve('OK'),
    payAddresses: new Set([STARS_PAYEE_RAW, PREMIUM_PAYEE_RAW]),
    linkMinValidityMs: linkMinValiditySec(30) * 1_000,
    hotWalletRaw: HOT_WALLET,
    now: () => (term.validUntil - RECORDED_LINK_LIFETIME_SEC) * 1_000,
    onLatch: (cause) => latches.push(cause),
  });
  return { adapter, api, latches };
}

const order = (months: number) => {
  const context = premiumContext(months);
  return { ...context, recipient: { ...context.recipient, providerRef: STORED } };
};

describe('Premium 6 and 12 months READY on the recorded answers (premfix SA I-3)', () => {
  it.each(TERMS)('%s: READY to the Premium payee; judgePrepared SENDs', async (_name, term) => {
    const built = build(term);
    const result = await built.adapter.prepare(order(term.months));
    if (result.status !== 'READY') throw new Error(`expected READY, got ${result.status}`);
    expect(built.latches).toEqual([]);
    const payloadBoc = premiumPayload(term.months, term.ref);
    expect(result.prepared.costMinor).toBe(BigInt(term.amountNano));
    expect(result.prepared.request).toEqual({
      fragment: {
        product: 'PREMIUM',
        reqId: RECORDED_PREMIUM_REQ_ID,
        months: term.months,
        ref: term.ref,
        refKey: term.ref.toLowerCase(),
        payloadHash: Cell.fromBase64(payloadBoc).hash().toString('hex'),
      },
      ton: {
        toAddress: PREMIUM_PAYEE_RAW,
        amountNano: term.amountNano,
        payloadBoc,
        linkValidUntilSec: term.validUntil,
      },
    });
    const both = {
      supplierMaxPerOrderMicroUsdt: 0n,
      payAddresses: new Set([STARS_PAYEE_RAW, PREMIUM_PAYEE_RAW]),
    };
    const at = (maxCostMinor: bigint) => ({
      costCurrency: 'TON' as const,
      costMinor: BigInt(term.amountNano),
      maxCostMinor,
    });
    expect(judgePrepared(at(BigInt(term.amountNano)), result.prepared, both)).toEqual({
      kind: 'SEND',
    });
    // Without the Premium payee in FRAGMENT_PAY_ADDRESSES the core holds before any SENDING row.
    const starsOnly = { ...both, payAddresses: new Set([STARS_PAYEE_RAW]) };
    expect(judgePrepared(at(BigInt(term.amountNano)), result.prepared, starsOnly)).toMatchObject({
      kind: 'HOLD',
      reason: 'ADAPTER_ERROR',
    });
    // One nanoton above the order's ceiling: held, never paid at a loss (rules/45).
    expect(judgePrepared(at(BigInt(term.amountNano) - 1n), result.prepared, both)).toMatchObject({
      kind: 'HOLD',
      reason: 'PRICE_ABOVE_MAX',
    });
  });

  it.each(TERMS)('%s: an order of 3 months on this link is REFUSED UNITS', async (_name, term) => {
    const built = build(term);
    const result = await built.adapter.prepare(order(3));
    expect(result).toEqual({
      status: 'REFUSED',
      reason: 'the payment comment names another count than the order',
      code: 'UNITS',
    });
    expect(built.latches).toEqual([]);
  });
});
