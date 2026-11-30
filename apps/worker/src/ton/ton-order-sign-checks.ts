import type { Tx } from '@repo/db';
import { duplicatePayload, fragmentReqIdOf } from './ton-duplicate-payload';
import { hold, holdReasonOf } from './ton-sign-guards';
import { linkStillValid } from './ton-tokens';
import type { NotStored, StoreOrder } from './ton-transfer.repository';

/**
 * The last checks of an ORDER payout inside the signing transaction, under the order and attempt
 * row locks, right before the message is signed (kept apart so ton-transfer.repository.ts stays one
 * readable file). Null: sign. The self-test has no order and none of these rules.
 */
export async function orderSignRefusal(
  tx: Tx,
  order: StoreOrder,
  validUntilSec: number,
  lagSec: number,
): Promise<NotStored | null> {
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
  if (await duplicatePayload(tx, order.orderId, order.payloadHash, reqId)) {
    await hold(tx, order.orderId, order.attemptId, 'DUPLICATE_PAYLOAD');
    return { kind: 'HELD', reason: holdReasonOf('DUPLICATE_PAYLOAD') };
  }
  return null;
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
export function assertSignedPayload(order: StoreOrder, signedPayloadHash: string): void {
  if (signedPayloadHash !== order.payloadHash) throw new SignedPayloadMismatchError();
}
