import type { Tx } from '@repo/db';
import { Cell } from '@ton/core';
import { payloadNamesRequest } from './ton-comment';
import { duplicatePayload, fragmentReqIdOf } from './ton-duplicate-payload';
import { hold, holdReasonOf } from './ton-sign-guards';
import { linkStillValid } from './ton-tokens';
import type { NotStored, StoreRequest } from './ton-transfer.repository';

/**
 * The last checks of an ORDER payout inside the signing transaction, under the order and attempt
 * row locks, right before the message is signed (kept apart so ton-transfer.repository.ts stays one
 * readable file). Null: sign. The self-test has no order and none of these rules.
 *
 * It takes the whole request, not its `order`: the terminal-refund scan (packages/db) reports any
 * value read off a member named `order` that is handed to another function, as it cannot tell the
 * StoreOrder context from the Prisma Order delegate (9B-M round 4 CR #2).
 */
export async function orderSignRefusal(
  tx: Tx,
  request: StoreRequest,
  lagSec: number,
): Promise<NotStored | null> {
  const order = request.order;
  if (order === null) return null;
  const validUntilSec = request.validUntilSec;
  // S8 round 2 (CR #1 / SA H-1): a job that waited (WALLET_BUSY backoff, a stalled worker resuming
  // its SENDING attempt) never signs a message that could reach the payee after its own deadline.
  const link = order.linkValidUntilSec;
  if (link !== null && !linkStillValid(validUntilSec, lagSec, link))
    return { kind: 'LINK_EXPIRED' };
  // S8 delta: one payload hash (and one Fragment request id) = one order, checked again right
  // before signing (ton-duplicate-payload.ts says why): attempt FAILED, order HELD ADAPTER_ERROR.
  // The request id is read from the attempt row this transaction holds locked.
  const own = await tx.fulfillmentAttempt.findUnique({
    where: { id: order.attemptId },
    select: { request: true },
  });
  const reqId = fragmentReqIdOf(own?.request);
  // Stage 2 (D-82 (4)(a), SA I-1): a Fragment payout's payload must still name its own request.
  if (reqId !== null) assertPayloadNamesRequest(own?.request, order.payloadHash, reqId);
  if (await duplicatePayload(tx, order.orderId, order.payloadHash, reqId)) {
    await hold(tx, order.orderId, order.attemptId, 'DUPLICATE_PAYLOAD');
    return { kind: 'HELD', reason: holdReasonOf('DUPLICATE_PAYLOAD') };
  }
  return null;
}

/** The `ton.payloadBoc` an attempt's request holds (fragment-payout-link.ts writes it), or null. */
function payloadBocOf(request: unknown): string | null {
  if (typeof request !== 'object' || request === null || Array.isArray(request)) return null;
  const ton: unknown = Reflect.get(request, 'ton');
  if (typeof ton !== 'object' || ton === null || Array.isArray(ton)) return null;
  const boc: unknown = Reflect.get(ton, 'payloadBoc');
  return typeof boc === 'string' && boc.length > 0 ? boc : null;
}

/**
 * The adapter refused any link whose payload does not name the request it initiated (op-0 comment,
 * one `Ref#<req_id>`). Here, right before signing, the attempt's stored payload must be the one
 * whose hash is signed AND still name the attempt's own `reqId`. A failure can only be a bug or a
 * changed row, so it is a programmer error like SignedPayloadMismatchError: thrown inside the
 * signing transaction, it rolls back, nothing is stored or broadcast; the job retries and its last
 * try ends in NEEDS_REVIEW (no new hold code, stage 2).
 */
export function assertPayloadNamesRequest(
  request: unknown,
  payloadHash: string,
  reqId: string,
): void {
  const boc = payloadBocOf(request);
  let payload: Cell | null;
  try {
    payload = boc === null ? null : Cell.fromBase64(boc);
  } catch {
    payload = null;
  }
  if (
    payload === null ||
    payload.hash().toString('hex') !== payloadHash ||
    !payloadNamesRequest(payload, reqId)
  ) {
    throw new PayloadRefMismatchError();
  }
}

/** The stored payload does not name the attempt's Fragment request (or is not the checked one). */
export class PayloadRefMismatchError extends Error {
  constructor() {
    super('the payload does not name its Fragment request: nothing stored, nothing sent');
    this.name = 'PayloadRefMismatchError';
  }
}

/** A programmer error: what was signed is not the payload the checks above were run for. */
export class SignedPayloadMismatchError extends Error {
  constructor() {
    super('the signed payload is not the checked one: nothing stored, nothing sent');
    this.name = 'SignedPayloadMismatchError';
  }
}

/**
 * Delta CR #1: the duplicate checks ran for `order.payloadHash`; the transfer stores the hash of
 * the body actually signed. They must be one value, or the one-payload-one-order rule (and the
 * unique index on the stored hash) would guard a different payload. Thrown inside the signing
 * transaction: it rolls back, nothing is stored or broadcast (fail-closed).
 */
export function assertSignedPayload(checkedPayloadHash: string, signedPayloadHash: string): void {
  if (signedPayloadHash !== checkedPayloadHash) throw new SignedPayloadMismatchError();
}
