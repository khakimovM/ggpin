import type { Exchange, RecorderApiMethod } from './fragment-record-client';
import type { FlowDeps, FlowResult, RecordFn, RunInput, StepName } from './fragment-record-flow';
import { linkFields, takeLink } from './fragment-record-link';
import { foundSecrets, readFound, readReqId } from './fragment-record-read';

// The gift steps of `fragment:record` (--gift-recipient): the production shape, where Stars and
// Premium go to ANOTHER account (myself=false); the purchase request and its payment link
// DESCRIPTION are recorded for an account that agreed to it. ("Access denied" on the Premium init
// in recordings 1 and 2 came from a missing payment_method=ton, fixed 2026-12-07.) Money-free like every other
// step: nothing is signed or sent; the tool has no such code.

/** The gift recipient's searches: a third person's answers, always under strict text. */
export const GIFT_SEARCH_STEPS: readonly StepName[] = [
  'search-stars-gift-recipient',
  'search-premium-gift-recipient',
];

/** The gift purchase steps: under strict text unless rule (a) holds for the gift recipient. */
export const GIFT_PURCHASE_STEPS: readonly StepName[] = [
  'init-buy-stars-gift',
  'get-buy-stars-gift-link',
  'init-gift-premium-gift',
  'get-gift-premium-gift-link',
];

/** The gift init answers: free text about a third person (SA L-1), always strict with digits. */
export const GIFT_INIT_STEPS: readonly StepName[] = [
  'init-buy-stars-gift',
  'init-gift-premium-gift',
];

export type GiftKey = 'starsGift' | 'premiumGift';

export interface GiftSpec {
  readonly key: GiftKey;
  /** Names the product in a stop reason ("stars gift", "premium gift"). */
  readonly label: string;
  readonly steps: { readonly search: StepName; readonly init: StepName; readonly link: StepName };
  readonly searchMethod: RecorderApiMethod;
  readonly searchFields: (query: string) => Record<string, string>;
  readonly initMethod: RecorderApiMethod;
  readonly initFields: (recipient: string) => Record<string, string>;
  readonly linkMethod: RecorderApiMethod;
  /** Calls the API on the page the product lives on (its hash, its referer). */
  readonly call: (method: RecorderApiMethod, fields: Record<string, string>) => Promise<Exchange>;
}

export interface GiftContext {
  readonly input: RunInput;
  readonly deps: FlowDeps;
  readonly result: FlowResult;
  readonly record: RecordFn;
}

type ApiCall = GiftSpec['call'];

/** The Premium gift steps (also listed as skipped when the Premium page has no api hash). */
export const PREMIUM_GIFT_STEPS = {
  search: 'search-premium-gift-recipient',
  init: 'init-gift-premium-gift',
  link: 'get-gift-premium-gift-link',
} as const satisfies GiftSpec['steps'];

/** Stars to the gift recipient: searchStarsRecipient → initBuyStarsRequest → getBuyStarsLink. */
export function starsGiftSpec(
  call: ApiCall,
  initFields: (recipient: string) => Record<string, string>,
): GiftSpec {
  return {
    key: 'starsGift',
    label: 'stars gift',
    steps: {
      search: 'search-stars-gift-recipient',
      init: 'init-buy-stars-gift',
      link: 'get-buy-stars-gift-link',
    },
    searchMethod: 'searchStarsRecipient',
    searchFields: (query) => ({ query, quantity: '' }),
    initMethod: 'initBuyStarsRequest',
    initFields,
    linkMethod: 'getBuyStarsLink',
    call,
  };
}

/** Premium to the gift recipient: the gift search → initGiftPremiumRequest → getGiftPremiumLink. */
export function premiumGiftSpec(call: ApiCall, months: string): GiftSpec {
  return {
    key: 'premiumGift',
    label: 'premium gift',
    steps: PREMIUM_GIFT_STEPS,
    searchMethod: 'searchPremiumGiftRecipient',
    searchFields: (query) => ({ query, months }),
    initMethod: 'initGiftPremiumRequest',
    // payment_method=ton as Fragment's own page sends it (without it: "Access denied").
    initFields: (recipient) => ({ recipient, months, payment_method: 'ton' }),
    linkMethod: 'getGiftPremiumLink',
    call,
  };
}

/**
 * search → init → link for the gift recipient; returns why the run must stop, or null. A
 * missing recipient or req_id skips the next steps (noted), it is never guessed around.
 */
export async function runGiftSteps(ctx: GiftContext, spec: GiftSpec): Promise<string | null> {
  const { input, deps, result, record } = ctx;
  const gift = input.giftRecipient;
  if (gift === null) return null;
  const search = await record(
    spec.steps.search,
    await spec.call(spec.searchMethod, spec.searchFields(gift)),
  );
  const found = readFound(search.response.body);
  // The gift recipient's recipient id, name and photo: redacted in EVERY file, never the owner's.
  result.giftSecrets.push(...foundSecrets(found));
  if (found === null) {
    result.skipped.push(spec.steps.init, spec.steps.link);
    deps.note(
      `${spec.steps.init}, ${spec.steps.link} skipped: no recipient in the gift search response`,
    );
    return null;
  }
  const init = await record(
    spec.steps.init,
    await spec.call(spec.initMethod, spec.initFields(found.recipient)),
  );
  const reqId = readReqId(init.response.body);
  if (reqId === null) {
    result.skipped.push(spec.steps.link);
    deps.note(`${spec.steps.link} skipped: no req_id in the gift init response`);
    return null;
  }
  const link = await record(
    spec.steps.link,
    await spec.call(spec.linkMethod, linkFields(reqId, input.tonConnect)),
  );
  // The sending wallet the link names is the owner's (into the owner's secrets, KEEP1).
  const facts = takeLink(link.response.body, result.secrets, reqId);
  result.linkPayloads[spec.key].push(...facts.payloads);
  if (facts.payTo === null)
    return `the ${spec.label} link response does not hold exactly one message`;
  result.keepAddresses.push(...facts.payTo);
  result.payAddresses[spec.key].push(...facts.payTo);
  return null;
}
