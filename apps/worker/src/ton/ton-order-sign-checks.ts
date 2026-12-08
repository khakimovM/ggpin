import type { Tx } from '@repo/db';
import { fragmentProductKind, type FragmentProductKind } from '@repo/shared';
import { Cell } from '@ton/core';
import { payeeOfAnotherProduct, recordedPayeeProduct } from '../adapters/fragment/fragment-payees';
import { fragmentComment } from './ton-comment';
import {
  duplicatePayload,
  fragmentRefKey,
  fragmentRefKeyOf,
  fragmentReqIdOf,
} from './ton-duplicate-payload';
import { hold, holdReasonOf } from './ton-sign-guards';
import type { TonNetwork } from './ton-mnemonic';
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
  // Owner 2026-12-08 (replaces D-82 (4)(a)): a Fragment payout's payload must still be the checked
  // one and name the attempt's own product, count and Ref, and (SA L-4, defense in depth) the
  // product and count of the ORDER row itself, read here under the order lock.
  let ordered: Ordered | null = null;
  if (reqId !== null) {
    const bought = await tx.order.findUnique({
      where: { id: order.orderId },
      select: { quantity: true, product: { select: { slug: true } } },
    });
    ordered =
      bought === null
        ? null
        : {
            product: orderedKind(bought.product.slug, request.network),
            units: bought.quantity,
          };
    assertFragmentPayload(own?.request, order.payloadHash, ordered);
  }
  // D-89 SA L-3 (+ SA L-1 of its review): both products' payees are in the allowlist, so it alone
  // would let a payout go to the wrong recorded Fragment account. A Fragment payout (reqId) goes
  // only to its order product's own payee; a payout without a Fragment reqId (not a Fragment
  // purchase, or a broken attempt) never goes to a recorded payee. Held like a payee outside it.
  if (payeeOfAnotherOrdered(request.toAddress, ordered)) {
    await hold(tx, order.orderId, order.attemptId, 'PAY_ADDRESS_NOT_ALLOWED');
    return { kind: 'HELD', reason: holdReasonOf('PAY_ADDRESS_NOT_ALLOWED') };
  }
  const refKey = reqId === null ? null : fragmentRefKeyOf(own?.request);
  if (await duplicatePayload(tx, order.orderId, order.payloadHash, reqId, refKey)) {
    await hold(tx, order.orderId, order.attemptId, 'DUPLICATE_PAYLOAD');
    return { kind: 'HELD', reason: holdReasonOf('DUPLICATE_PAYLOAD') };
  }
  return null;
}

/** An object member of `value`, or null. */
function objectAt(value: unknown, key: string): object | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const member: unknown = Reflect.get(value, key);
  return typeof member === 'object' && member !== null && !Array.isArray(member) ? member : null;
}

/** The `ton.payloadBoc` an attempt's request holds (fragment-payout-link.ts writes it), or null. */
function payloadBocOf(request: unknown): string | null {
  const ton = objectAt(request, 'ton');
  const boc: unknown = ton === null ? undefined : Reflect.get(ton, 'payloadBoc');
  return typeof boc === 'string' && boc.length > 0 ? boc : null;
}

/**
 * The Fragment product of the order row. On mainnet (the only network a live adapter pays on) a
 * slug that names no Fragment product is null and never signed (the live adapter refuses it at
 * prepare: PRODUCT). Off mainnet, the dry-run simulator sells any test product as Stars (its own
 * rule, simulated-fragment.adapter.ts), so such a slug is read as Stars there.
 */
export function orderedKind(slug: string, network: TonNetwork): FragmentProductKind | null {
  return fragmentProductKind(slug) ?? (network === 'mainnet' ? null : 'STARS');
}

/**
 * D-89 SA L-3: whether the payee (raw) must not be paid for this order: the recorded Fragment payee
 * of another product than the order row's. `ordered` null (no Fragment reqId on the attempt, or no
 * order row) or without a Fragment product: any recorded payee is refused (fail-closed; a Fragment
 * attempt without reqId or a non-Fragment slug never reaches a Fragment account). An address that
 * is no recorded payee is never refused here: the allowlist alone judges it.
 */
export function payeeOfAnotherOrdered(toAddress: string, ordered: Ordered | null): boolean {
  const product = ordered?.product ?? null;
  if (product === null) return recordedPayeeProduct(toAddress) !== null;
  return payeeOfAnotherProduct(toAddress, product);
}

/** What the ORDER row says was bought (SA L-4): its Fragment product (null: not one) and count. */
export interface Ordered {
  readonly product: FragmentProductKind | null;
  readonly units: number;
}

interface Bought {
  readonly product: unknown;
  readonly units: unknown;
  readonly ref: unknown;
  readonly refKey: unknown;
}

/** What the attempt's `fragment` says was bought: the product, its count and the comment's Ref. */
function boughtOf(request: unknown): Bought | null {
  const fragment = objectAt(request, 'fragment');
  if (fragment === null) return null;
  const product: unknown = Reflect.get(fragment, 'product');
  const units: unknown = Reflect.get(fragment, product === 'PREMIUM' ? 'months' : 'quantity');
  return {
    product,
    units,
    ref: Reflect.get(fragment, 'ref'),
    refKey: Reflect.get(fragment, 'refKey'),
  };
}

/**
 * The adapter refused any link whose payload comment is not the recorded form of the order's
 * product and count with one well-shaped Ref (owner 2026-12-08; the Ref is Fragment's own
 * reference, not the req_id). Here, right before signing, the attempt's stored payload must be the
 * one whose hash is signed AND its comment must still name the product, the count and the Ref the
 * attempt's request records (and its normalized key), AND the product and count of the order row
 * (`ordered`, SA L-4; null: no order row). A failure can only be a bug or a changed row, so it is a programmer
 * error like SignedPayloadMismatchError: thrown inside the signing transaction, it rolls back,
 * nothing is stored or broadcast; the job retries and its last try ends in NEEDS_REVIEW.
 */
export function assertFragmentPayload(
  request: unknown,
  payloadHash: string,
  ordered: Ordered | null,
): void {
  const boc = payloadBocOf(request);
  let payload: Cell | null;
  try {
    payload = boc === null ? null : Cell.fromBase64(boc);
  } catch {
    payload = null;
  }
  if (payload === null || payload.hash().toString('hex') !== payloadHash) {
    throw new PayloadRefMismatchError();
  }
  const comment = fragmentComment(payload);
  const bought = boughtOf(request);
  if (
    comment === null ||
    comment.units === null ||
    bought === null ||
    ordered === null ||
    comment.product !== bought.product ||
    comment.product !== ordered.product ||
    comment.units !== bought.units ||
    comment.units !== ordered.units ||
    comment.ref !== bought.ref ||
    fragmentRefKey(comment.ref) !== bought.refKey
  ) {
    throw new PayloadRefMismatchError();
  }
}

/**
 * The stored payload is not the checked one, or its comment does not name the attempt's product,
 * count and Ref (the class name is kept from stage 2: the e2e suites and logs know it).
 */
export class PayloadRefMismatchError extends Error {
  constructor() {
    super('the payload does not name its Fragment purchase: nothing stored, nothing sent');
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
