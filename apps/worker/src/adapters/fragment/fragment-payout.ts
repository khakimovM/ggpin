import {
  RecipientCheckResultSchema,
  type FragmentProductKind,
  type RecipientCheckResult,
} from '@repo/shared';
import type { PrepareRefusalCode, PrepareResult } from '../fulfillment-adapter';
import type {
  FailedAnswer,
  FragmentParser,
  InitAnswer,
  LinkAnswer,
  SearchAnswer,
} from './fragment-answers';
import {
  FragmentShapeError,
  FragmentUnavailableError,
  type FragmentApi,
  type SessionPin,
} from './fragment-api-client';
import { initForm, linkForm, searchForm, type FragmentProductSpec } from './fragment-forms';
import { payoutOf } from './fragment-payout-link';

// What the real Fragment adapter decides from the parse layer's answers (phase 5 S8). Pure
// mapping: no I/O but the client calls, so every rule has a unit test on synthetic answers while
// the parse layer waits for the fixtures.
//
// Before any value moves (rules/45 steps 3-5; the processor still compares the cost with the
// order's stored ceiling and the TON module checks the limits, the balance, the payee and the
// link's deadline again, under its row locks):
//
// | answer                                  | prepare                                          |
// | search NOT_FOUND                        | RECIPIENT_GONE (FAILED + REFUND)                 |
// | search FOUND, another recipient         | RECIPIENT_CHANGED (FAILED + REFUND)              |
// | search HAS_PREMIUM (Premium)            | RECIPIENT_REFUSED (FAILED + REFUND, D-68 (2))    |
// | KYC / WALLET                            | REFUSED KYC / WALLET (HELD ADAPTER_ERROR, alert) |
// | an unknown {"error"} (DENIED, stage 2)  | DENIED: REFUSED, no code (HELD + held alert);    |
// |                                         | 3 in a row on different orders close the latch   |
// | the link's own rules                    | fragment-payout-link.ts (payee, wallet, Ref ...) |
// | SESSION / BUSY / a stale hash twice     | throw transient (retry, last try NO_ADAPTER)     |
// | another session row in between (CR #6)  | throw transient SESSION_CHANGED                  |
// | any shape we do not know, a parse throw | SHAPE (the adapter latches DOWN, throws)         |
// | everything fine                         | READY with the TON instruction + link deadline   |

/** Fragment's request id as stored on the attempt (a bounded, printable token). */
const REQ_ID = /^[A-Za-z0-9_-]{1,128}$/;

export type CheckOutcome =
  | { readonly kind: 'RESULT'; readonly result: RecipientCheckResult }
  | { readonly kind: 'UNAVAILABLE' }
  | { readonly kind: 'SHAPE' };

/** A recipient check's answer (validateRecipient). */
export function checkFound(kind: FragmentProductKind, answer: SearchAnswer): CheckOutcome {
  switch (answer.kind) {
    case 'NOT_FOUND':
      return { kind: 'RESULT', result: { status: 'NOT_FOUND' } };
    case 'HAS_PREMIUM':
      if (kind !== 'PREMIUM') return { kind: 'SHAPE' };
      return { kind: 'RESULT', result: { status: 'REFUSED', reason: 'HAS_PREMIUM' } };
    case 'FAILED':
      return answer.failure === 'SHAPE' ? { kind: 'SHAPE' } : { kind: 'UNAVAILABLE' };
    case 'FOUND': {
      if (kind !== 'PREMIUM' && answer.notices.length > 0) return { kind: 'SHAPE' };
      const result = RecipientCheckResultSchema.safeParse({
        status: 'FOUND',
        providerRef: answer.recipient,
        displayName: answer.displayName,
        ...(answer.notices.length > 0 ? { notices: [...answer.notices] } : {}),
      });
      // A name or handle our own schema refuses (control characters, too long): "could not
      // tell" for this one recipient, not a broken adapter.
      return result.success ? { kind: 'RESULT', result: result.data } : { kind: 'UNAVAILABLE' };
    }
  }
}

export type PayoutOutcome =
  | { readonly kind: 'RESULT'; readonly result: PrepareResult }
  | { readonly kind: 'SHAPE'; readonly method: string }
  /** A well-formed `{"error"}` we do not know (owner decision 2): the adapter holds this order. */
  | { readonly kind: 'DENIED'; readonly method: string };

export interface PayoutDeps {
  readonly client: FragmentApi;
  readonly parser: FragmentParser;
  readonly payAddresses: ReadonlySet<string>;
  readonly nowMs: () => number;
  /** linkMinValiditySec(TON_SEND_VALID_SEC) in ms: a link that ends sooner is not paid. */
  readonly linkMinValidityMs: number;
  /** TON_WALLET_ADDRESS, raw: a link made out for another wallet is refused (owner decision 4). */
  readonly hotWalletRaw: string;
}

export interface PayoutArgs {
  readonly orderId: string;
  readonly spec: FragmentProductSpec;
  readonly units: number;
  readonly username: string;
  /** The adapter's own handle the customer confirmed (never logged). */
  readonly storedRef: string;
  readonly signal: AbortSignal;
}

const isStale = (answer: { readonly kind: string; readonly failure?: string }): boolean =>
  answer.kind === 'FAILED' && answer.failure === 'STALE_HASH';

/** A FAILED answer of a step: a hold, a retry (throw) or the shape latch. */
function failed(answer: FailedAnswer, method: string): PayoutOutcome {
  switch (answer.failure) {
    case 'SHAPE':
      return { kind: 'SHAPE', method };
    case 'DENIED':
      return { kind: 'DENIED', method };
    case 'KYC':
      return refused('KYC', 'fragment asks for a verification (KYC) first');
    case 'WALLET':
      return refused('WALLET', 'no usable TON wallet is connected to the Fragment session');
    case 'SESSION':
    case 'BUSY':
    case 'STALE_HASH':
      throw new FragmentUnavailableError(answer.failure === 'SESSION' ? 'LOGGED_OUT' : 'BUSY');
  }
}

function refused(code: PrepareRefusalCode, reason: string): PayoutOutcome {
  return { kind: 'RESULT', result: { status: 'REFUSED', reason, code } };
}

function result(result: PrepareResult): PayoutOutcome {
  return { kind: 'RESULT', result };
}

/**
 * Stage 2 fix (SA M-1 / CR #2): the search again on the payment path reads what a CUSTOMER typed
 * (a deleted account, an odd name). An answer we do not know there holds THIS order before any
 * value moves (REFUSED without a code: HELD + the `held` alert); it never latches the adapter and
 * never counts in the denial streak, so no customer can switch Fragment off for everyone. The
 * SHAPE latch and the streak stay for init and link, which are about OUR purchase request.
 */
const SEARCH_UNKNOWN: PayoutOutcome = result({
  status: 'REFUSED',
  reason: 'the recipient search answered something we do not know',
});

/** search -> init -> link on ONE session row; a parse throw is a SHAPE of its method (CR #7). */
export async function preparePayout(deps: PayoutDeps, args: PayoutArgs): Promise<PayoutOutcome> {
  try {
    return await steps(deps, args, { id: null });
  } catch (error) {
    if (error instanceof FragmentShapeError) {
      return error.method === args.spec.search
        ? SEARCH_UNKNOWN
        : { kind: 'SHAPE', method: error.method };
    }
    throw error;
  }
}

async function steps(deps: PayoutDeps, args: PayoutArgs, pin: SessionPin): Promise<PayoutOutcome> {
  const { client, parser } = deps;
  const { spec, signal } = args;
  const kind = spec.kind;
  const found = await client.call(
    spec,
    spec.search,
    searchForm(kind, args.username, args.units),
    'PAYMENT',
    signal,
    (raw): SearchAnswer => parser.search(kind, raw),
    isStale,
    pin,
  );
  if (found.kind === 'FAILED') {
    if (found.failure === 'SHAPE' || found.failure === 'DENIED') return SEARCH_UNKNOWN;
    return failed(found, spec.search);
  }
  if (found.kind === 'NOT_FOUND') return result({ status: 'RECIPIENT_GONE' });
  if (found.kind === 'HAS_PREMIUM') {
    return kind === 'PREMIUM' ? result({ status: 'RECIPIENT_REFUSED' }) : SEARCH_UNKNOWN;
  }
  if (kind !== 'PREMIUM' && found.notices.length > 0) return SEARCH_UNKNOWN;
  if (!parser.sameRecipient(args.storedRef, found.recipient)) {
    return result({ status: 'RECIPIENT_CHANGED' });
  }

  const init = await client.call(
    spec,
    spec.init,
    initForm(kind, found.recipient, args.units),
    'PAYMENT',
    signal,
    (raw): InitAnswer => parser.init(kind, raw),
    isStale,
    pin,
  );
  if (init.kind === 'FAILED') return failed(init, spec.init);
  // SA (parser item 2): the init price is required, the link's amount is compared with it.
  if (!REQ_ID.test(init.reqId) || init.amountNano === null) {
    return { kind: 'SHAPE', method: spec.init };
  }

  const link = await client.call(
    spec,
    spec.link,
    linkForm(init.reqId),
    'PAYMENT',
    signal,
    (raw): LinkAnswer => parser.link(kind, raw),
    isStale,
    pin,
  );
  if (link.kind === 'FAILED') return failed(link, spec.link);
  return payoutOf(deps, args, init.reqId, init.amountNano, link);
}
