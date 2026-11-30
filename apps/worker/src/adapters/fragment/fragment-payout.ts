import {
  RecipientCheckResultSchema,
  type FragmentProductKind,
  type RecipientCheckResult,
} from '@repo/shared';
import { FRAGMENT_ADAPTER } from '../../pricing-sync/cost-sources/cost-source';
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
import { checkedMessage } from './fragment-payload';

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
// | link payee not in FRAGMENT_PAY_ADDRESSES| REFUSED PAYEE (HELD; the adapter latches DOWN)   |
// | link amount != init price               | REFUSED AMOUNT_MISMATCH (HELD)                   |
// | SESSION / BUSY / a stale hash twice     | throw transient (retry, last try NO_ADAPTER)     |
// | link valid for less than the minimum    | throw transient LINK_EXPIRED                     |
// | another session row in between (CR #6)  | throw transient SESSION_CHANGED                  |
// | any shape we do not know, a parse throw | SHAPE (the adapter latches DOWN, throws)         |
// | everything fine                         | READY with the TON instruction + link deadline   |

/** Fragment's request id as stored on the attempt (a bounded, printable token). */
const REQ_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** A link valid for longer than this is not one we know (TODO(fixtures): the real lifetime). */
export const LINK_MAX_VALIDITY_SEC = 24 * 60 * 60;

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
  | { readonly kind: 'SHAPE'; readonly method: string };

export interface PayoutDeps {
  readonly client: FragmentApi;
  readonly parser: FragmentParser;
  readonly payAddresses: ReadonlySet<string>;
  readonly nowMs: () => number;
  /** linkMinValiditySec(TON_SEND_VALID_SEC) in ms: a link that ends sooner is not paid. */
  readonly linkMinValidityMs: number;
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

/** search -> init -> link on ONE session row; a parse throw is a SHAPE of its method (CR #7). */
export async function preparePayout(deps: PayoutDeps, args: PayoutArgs): Promise<PayoutOutcome> {
  try {
    return await steps(deps, args, { id: null });
  } catch (error) {
    if (error instanceof FragmentShapeError) return { kind: 'SHAPE', method: error.method };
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
  if (found.kind === 'FAILED') return failed(found, spec.search);
  if (found.kind === 'NOT_FOUND') return result({ status: 'RECIPIENT_GONE' });
  if (found.kind === 'HAS_PREMIUM') {
    return kind === 'PREMIUM'
      ? result({ status: 'RECIPIENT_REFUSED' })
      : { kind: 'SHAPE', method: spec.search };
  }
  if (kind !== 'PREMIUM' && found.notices.length > 0) return { kind: 'SHAPE', method: spec.search };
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

/** The TON instruction of a link, or why it is not paid. */
function payoutOf(
  deps: PayoutDeps,
  args: PayoutArgs,
  reqId: string,
  initAmountNano: bigint,
  link: Extract<LinkAnswer, { readonly kind: 'OK' }>,
): PayoutOutcome {
  const method = args.spec.link;
  // One transfer to Fragment, nothing else (a second message is not one we know how to pay).
  const [message, ...more] = link.messages;
  if (message === undefined || more.length > 0) return { kind: 'SHAPE', method };
  const checked = checkedMessage(message);
  if (checked === null) return { kind: 'SHAPE', method };
  const validUntilSec = link.validUntilSec;
  // SA L-2: a deadline is required and must be a plausible unix time (NaN, null, absurd -> SHAPE).
  const nowMs = deps.nowMs();
  if (
    validUntilSec === null ||
    !Number.isSafeInteger(validUntilSec) ||
    validUntilSec <= 0 ||
    validUntilSec > Math.floor(nowMs / 1_000) + LINK_MAX_VALIDITY_SEC
  ) {
    return { kind: 'SHAPE', method };
  }
  if (!deps.payAddresses.has(checked.toAddress)) {
    return refused('PAYEE', 'the payee is not in FRAGMENT_PAY_ADDRESSES');
  }
  if (initAmountNano !== message.amountNano) {
    return refused('AMOUNT_MISMATCH', 'the link amount differs from the init price');
  }
  if (validUntilSec * 1_000 < nowMs + deps.linkMinValidityMs) {
    throw new FragmentUnavailableError('LINK_EXPIRED');
  }
  // Typed as a JSON record: a ternary of two literals widens to optional undefined keys.
  const units: Record<string, number> =
    args.spec.kind === 'STARS' ? { quantity: args.units } : { months: args.units };
  return result({
    status: 'READY',
    prepared: {
      adapter: FRAGMENT_ADAPTER,
      costCurrency: 'TON',
      costMinor: message.amountNano,
      request: {
        fragment: { product: args.spec.kind, reqId, ...units, payloadHash: checked.payloadHash },
        ton: {
          toAddress: checked.toAddress,
          amountNano: message.amountNano.toString(),
          payloadBoc: message.payloadBoc,
          // The TON module refuses to sign once this deadline cannot be met (CR #1 / SA H-1).
          linkValidUntilSec: validUntilSec,
        },
      },
      // The TON module writes the signed message hash itself (S5): no reference before SENDING.
      externalRef: null,
    },
  });
}
