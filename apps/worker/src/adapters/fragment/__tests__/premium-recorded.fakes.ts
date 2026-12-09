import { parseTonAddress, rawAddress } from '../../../ton/ton-address';
import { linkMinValiditySec } from '../../../ton/ton-tokens';
import type { RawAnswer } from '../fragment-answers';
import type { FragmentApi } from '../fragment-api-client';
import type { FragmentAdapterMethod, FragmentProductSpec } from '../fragment-forms';
import type { LatchCause } from '../fragment-latch';
import { RECORDED_FRAGMENT_PARSER } from '../fragment-parser';
import { FragmentAdapter } from '../fragment.adapter';
import {
  RECORDED_PREMIUM_AT_SEC,
  RECORDED_PREMIUM_PAYEE,
  RECORDED_STARS_PAYEE,
  SYNTHETIC_PREMIUM_REF,
  giftPremiumLink,
  initGiftPremium,
  premiumComment,
  searchPremiumFound,
} from '../__fixtures__/fragment-premium-recorded';
import { HOT_WALLET, commentBoc } from './fragment-adapter.fakes';

// The REAL parse layer (RECORDED_FRAGMENT_PARSER) behind the real adapter, fed the recorded Premium
// response bodies (fixture: keys and types as recorded, values synthetic). Unlike the scripted
// doubles of fragment-adapter.fakes.ts, every answer here goes through Fragment's JSON and the
// strict schemas, so these tests cover the whole parse -> payout path of a Premium order.

/** The recorded payees in the raw form FRAGMENT_PAY_ADDRESSES holds (tonPayAddressesOf). */
export const PREMIUM_PAYEE_RAW = rawAddress(parseTonAddress(RECORDED_PREMIUM_PAYEE, 'payee'));
export const STARS_PAYEE_RAW = rawAddress(parseTonAddress(RECORDED_STARS_PAYEE, 'payee'));

/** The recorded payload form for `months` with Fragment's own Ref (not the req_id). */
export function premiumPayload(months: 3 | 6 | 12 = 3, ref = SYNTHETIC_PREMIUM_REF): string {
  return commentBoc(premiumComment(months, ref));
}

/** A client that answers each method with its recorded body (JSON) through the given parse. */
export class RecordedApi implements FragmentApi {
  readonly methods: FragmentAdapterMethod[] = [];
  readonly bodies = new Map<FragmentAdapterMethod, unknown>([
    ['searchPremiumGiftRecipient', searchPremiumFound],
    ['initGiftPremiumRequest', initGiftPremium],
    ['getGiftPremiumLink', giftPremiumLink(HOT_WALLET, premiumPayload())],
  ]);

  call<A>(
    _spec: FragmentProductSpec,
    method: FragmentAdapterMethod,
    _fields: Readonly<Record<string, string>>,
    _lane: unknown,
    _signal: AbortSignal,
    parse: (raw: RawAnswer) => A,
  ): Promise<A> {
    this.methods.push(method);
    const body = this.bodies.get(method);
    // A method without a recorded body answers like a page, never like an API answer.
    const raw: RawAnswer =
      body === undefined
        ? { status: 200, body: '<html>' }
        : { status: 200, body: JSON.stringify(body) };
    return Promise.resolve(parse(raw));
  }

  /** The link answer with its payload, payee or amount replaced. */
  setLink(patch: { payload?: string; address?: string; amount?: string }): void {
    const link = giftPremiumLink(HOT_WALLET, patch.payload ?? premiumPayload(), patch.address);
    const [message] = link.transaction.messages;
    if (message !== undefined && patch.amount !== undefined) message.amount = patch.amount;
    this.bodies.set('getGiftPremiumLink', link);
  }
}

export interface RecordedBuilt {
  readonly adapter: FragmentAdapter;
  readonly api: RecordedApi;
  readonly latches: LatchCause[];
}

/**
 * The adapter at the recording's time with TON_SEND_VALID_SEC = 30 (production, D-83 (5)).
 * `payAddresses`: both recorded payees unless the test says otherwise (SA I-3 b).
 */
export function buildRecordedAdapter(
  payAddresses: readonly string[] = [STARS_PAYEE_RAW, PREMIUM_PAYEE_RAW],
): RecordedBuilt {
  const api = new RecordedApi();
  const latches: LatchCause[] = [];
  const adapter = new FragmentAdapter({
    client: api,
    parser: RECORDED_FRAGMENT_PARSER,
    sessionHealth: () => Promise.resolve('OK'),
    payAddresses: new Set(payAddresses),
    linkMinValidityMs: linkMinValiditySec(30) * 1_000,
    hotWalletRaw: HOT_WALLET,
    now: () => RECORDED_PREMIUM_AT_SEC * 1_000,
    onLatch: (cause) => latches.push(cause),
  });
  return { adapter, api, latches };
}
