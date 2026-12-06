import type { PrepareRefusalCode } from '../fulfillment-adapter';
import { FRAGMENT_ADAPTER } from '../../pricing-sync/cost-sources/cost-source';
import { payloadNamesRequest } from '../../ton/ton-comment';
import { TonAddressError, parseTonAddress, rawAddress } from '../../ton/ton-address';
import type { LinkAnswer } from './fragment-answers';
import { FragmentUnavailableError } from './fragment-api-client';
import { checkedMessage, checkedPayload } from './fragment-payload';
import type { PayoutArgs, PayoutDeps, PayoutOutcome } from './fragment-payout';

// The TON instruction of a Fragment payment link, or why it is not paid (phase 5 S8; split from
// fragment-payout.ts in stage 2). Every rule runs BEFORE anything is signed; the TON module checks
// the payee, the deadline, the payload and its Ref again under its row locks.
//
// | link                                               | outcome                               |
// | not exactly one message, a bad message             | SHAPE (latch)                         |
// | no / absurd validUntil (SA L-2)                    | SHAPE (latch)                         |
// | confirm id ≠ init req_id                           | SHAPE (latch)                         |
// | payload not an op-0 comment naming Ref#<req_id>    | SHAPE (latch) — D-82 (4)(a), SA I-1   |
// | payee not in FRAGMENT_PAY_ADDRESSES                | REFUSED PAYEE (HELD, latch)           |
// | no / unreadable `from`                             | SHAPE (latch)                         |
// | `from` is not our hot wallet (owner decision 4)    | REFUSED WALLET (HELD + held alert)    |
// | link amount ≠ init price                           | REFUSED AMOUNT_MISMATCH (HELD)        |
// | link valid for less than the minimum               | throw transient LINK_EXPIRED          |
//
// A Ref naming another request means the payload is not the one for the purchase we initiated (its
// recipient, quantity and price): never paid. It is SHAPE, not a per-order refusal, because a
// Fragment change of the comment's form would hit every order alike (owner: refused before signing).

/**
 * The longest link lifetime we accept. The recorded link lived ~120 s (validUntil − the recording's
 * time, fixture 2026-11-30); this leaves room for a slower Fragment without accepting a deadline
 * that is not a link's.
 */
export const LINK_MAX_VALIDITY_SEC = 15 * 60;

function refused(code: PrepareRefusalCode, reason: string): PayoutOutcome {
  return { kind: 'RESULT', result: { status: 'REFUSED', reason, code } };
}

/** The raw form of the link's `from`, or null when it is not a TON address. */
function rawFrom(from: string): string | null {
  try {
    return rawAddress(parseTonAddress(from, 'the link sender'));
  } catch (error) {
    if (error instanceof TonAddressError) return null;
    throw error;
  }
}

/** Whether a deadline is a plausible unix time for a fresh link (SA L-2). */
function plausibleDeadline(validUntilSec: number | null, nowMs: number): validUntilSec is number {
  return (
    validUntilSec !== null &&
    Number.isSafeInteger(validUntilSec) &&
    validUntilSec > 0 &&
    validUntilSec <= Math.floor(nowMs / 1_000) + LINK_MAX_VALIDITY_SEC
  );
}

export function payoutOf(
  deps: PayoutDeps,
  args: PayoutArgs,
  reqId: string,
  initAmountNano: bigint,
  link: Extract<LinkAnswer, { readonly kind: 'OK' }>,
): PayoutOutcome {
  const shape: PayoutOutcome = { kind: 'SHAPE', method: args.spec.link };
  // One transfer to Fragment, nothing else (a second message is not one we know how to pay).
  const [message, ...more] = link.messages;
  if (message === undefined || more.length > 0) return shape;
  const checked = checkedMessage(message);
  if (checked === null) return shape;
  const nowMs = deps.nowMs();
  const validUntilSec = link.validUntilSec;
  if (!plausibleDeadline(validUntilSec, nowMs)) return shape;
  if (link.confirmId !== reqId) return shape;
  const payload = checkedPayload(message.payloadBoc);
  if (payload === null || !payloadNamesRequest(payload, reqId)) return shape;
  if (!deps.payAddresses.has(checked.toAddress)) {
    return refused('PAYEE', 'the payee is not in FRAGMENT_PAY_ADDRESSES');
  }
  const from = link.from === null ? null : rawFrom(link.from);
  if (from === null) return shape;
  if (from !== deps.hotWalletRaw) {
    return refused('WALLET', 'the link is made out for another wallet than our hot wallet');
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
  return {
    kind: 'RESULT',
    result: {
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
    },
  };
}

/**
 * How long a fresh Fragment payment link lives: ~120 s in the owner's recording (validUntil minus
 * the recording's time, 2026-11-30). SA I-3: our own minimum (linkMinValiditySec) must leave room
 * inside it, or every prepare would end LINK_EXPIRED and every order would be held.
 */
export const FRAGMENT_LINK_LIFETIME_SEC = 120;
/** The room left for the time from Fragment's answer to our prepare's check (network, parsing). */
export const LINK_ANSWER_RESERVE_SEC = 15;

/** Whether our minimum link validity fits inside the recorded link lifetime (SA I-3). */
export function linkLifetimeFits(minValiditySec: number): boolean {
  return minValiditySec + LINK_ANSWER_RESERVE_SEC <= FRAGMENT_LINK_LIFETIME_SEC;
}
