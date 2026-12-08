import type { PageMarkers } from '../adapters/fragment/fragment-page';
import type { SecretValue } from '../adapters/fragment/fixture-sanitizer';
import type { Exchange, FetchLike } from './fragment-record-client';
import type { TonConnectInfo } from './fragment-record-inputs';
import type { PayloadInfo } from './fragment-record-read';

// The types of the recording flow (split from fragment-record-flow.ts, which re-exports them):
// the step names, the input, the dependencies and the result a run builds.

export type StepName =
  | 'page-logged-in'
  | 'search-stars-recipient'
  | 'init-buy-stars'
  | 'get-buy-stars-link'
  | 'page-premium-gift'
  | 'search-premium-recipient'
  | 'search-premium-holder'
  | 'init-gift-premium'
  | 'get-gift-premium-link'
  | 'page-logged-out'
  | 'init-buy-stars-after-10min'
  | 'search-stars-recipient-after-10min'
  | 'search-stars-not-found'
  | 'search-stars-gift-recipient'
  | 'init-buy-stars-gift'
  | 'get-buy-stars-gift-link'
  | 'init-buy-stars-gift-repeat'
  | 'get-buy-stars-gift-link-repeat'
  | 'search-premium-gift-recipient'
  | 'init-gift-premium-gift'
  | 'get-gift-premium-gift-link';

export interface RecordedStep {
  readonly step: StepName;
  readonly exchange: Exchange;
}

export interface FlowInput {
  readonly cookies: ReadonlyMap<string, string>;
  readonly username: string;
  readonly confirmNoPayment: boolean;
  readonly recipientAgeCheck: boolean;
  /** One search for a random username nobody has (Q-5): what "not found" looks like. */
  readonly notFoundCheck?: boolean;
  readonly tonConnect: TonConnectInfo | null;
  /** An account that already has Premium (Q10), searched only when given. */
  readonly premiumHolder: string | null;
  /** Another account that agreed to the gift steps (needs --confirm-no-payment); else absent. */
  readonly giftRecipient?: string | null;
  /** Gift runs: the Stars quantity of the gift init (--gift-stars; default 50). */
  readonly giftStars?: number;
  /** Gift runs: the Premium months of the gift search and init (--gift-months; default 3). */
  readonly giftMonths?: number;
  /** Gift runs: the gift Stars init and link once more, the two Refs compared (SA L-7). */
  readonly refRepeatCheck?: boolean;
}

/** The input once read: no gift recipient is `null`; the gift quantities have their defaults. */
export type RunInput = FlowInput & {
  readonly giftRecipient: string | null;
  readonly giftStars: number;
  readonly giftMonths: number;
  readonly refRepeatCheck: boolean;
};

/**
 * --ref-repeat-check (SA L-7): did a second gift Stars init + link for the same recipient give
 * the same payment Ref, and the same req_id? Booleans only: the Refs are compared in memory.
 */
export interface RefRepeat {
  readonly sameRef: boolean;
  /** The same Ref when case is ignored: the adapter's one-Ref-one-order key is lower case. */
  readonly sameRefKey: boolean;
  readonly sameReqId: boolean;
}

/** What a gift run asked for (summary.gift): the Stars quantity and the Premium months. */
export interface GiftUnits {
  readonly stars: number;
  readonly months: number;
}

export interface FlowDeps {
  readonly fetch: FetchLike;
  readonly sleep: (ms: number) => Promise<void>;
  readonly onExchange: (recorded: RecordedStep) => Promise<void>;
  readonly note: (line: string) => void;
}

export interface PerProduct<T> {
  readonly stars: T[];
  readonly premium: T[];
  /** The --gift-recipient steps (myself=false); empty without the option. */
  readonly starsGift: T[];
  readonly premiumGift: T[];
}

export interface FlowResult {
  readonly steps: RecordedStep[];
  readonly secrets: SecretValue[];
  /** What only the premium holder's search can show (its username, name, photo, recipient). */
  readonly holderSecrets: SecretValue[];
  /** What only the gift recipient's steps can show (its username, name, photo, recipient). */
  readonly giftSecrets: SecretValue[];
  /** Every pay address kept by the sanitizer (Stars and Premium, own and gift). */
  readonly keepAddresses: string[];
  readonly payAddresses: PerProduct<string>;
  readonly markers: {
    loggedIn: PageMarkers | null;
    premiumGift: PageMarkers | null;
    loggedOut: PageMarkers | null;
  };
  apiHashLength: number | null;
  /** Null when the Premium page was not reached. */
  premiumApiHash: { found: boolean; sameAsStars: boolean | null } | null;
  readonly skipped: StepName[];
  stoppedBy: string | null;
  readonly cookieNames: string[];
  readonly setCookieNames: string[];
  readonly linkPayloads: PerProduct<PayloadInfo>;
  /** --recipient-age-check: whether a search 10 min later gave the same `recipient` (Q-4). */
  recipientStable: boolean | null;
  /** Gift runs only: the quantities the gift steps asked for; null without --gift-recipient. */
  readonly gift: GiftUnits | null;
  /** --ref-repeat-check only (and only when both links held one Ref each); else null. */
  refRepeat: RefRepeat | null;
}
