import type { Prisma, Tx } from '@repo/db';

/** The attempt request key that holds the TON payload's cell hash (fulfill-fresh writes it). */
export const TON_PAYLOAD_HASH_KEY = 'tonPayloadHash';

/** Where a Fragment attempt's request keeps Fragment's request id (fragment-payout-link.ts). */
const FRAGMENT_REQ_ID_PATH = ['fragment', 'reqId'];
/**
 * Where it keeps the payload comment's `Ref#` NORMALIZED (lower case, SA L-2): the one-Ref-one-order
 * key. `fragment.ref` keeps the Ref as written (the chain lookup); the key never differs by case.
 */
const FRAGMENT_REF_KEY_PATH = ['fragment', 'refKey'];

// One payload hash belongs to ONE order (S8 round 2, owner 2026-11-30, SA M-2; delta re-review:
// the head session's rule), and so does one Fragment request id (delta CR #2): a link's payload
// and its request id belong to one purchase. There is no lawful reason for either on two orders:
// a confused provider, a replayed answer or a bug of ours. So ANY other order's attempt (its
// `request.tonPayloadHash` or `request.fragment.reqId`) or ORDER transfer with this hash blocks,
// whatever its status: an EXPIRED transfer may still get its late chain fact (the reconciler's
// 72 h window) after we looked, and "provably unpaid now" is not "unpaid". Blocking too much costs
// a HELD order (the owner looks), never money. Without a request id (not a Fragment attempt, an
// older row) only the hash is compared. The payment comment's Ref is a third key (owner 2026-12-08):
// since it is Fragment's own reference and not the req_id, a link that reuses ANOTHER order's Ref
// under a new req_id and a re-serialised payload (both other keys new, D-82 (4)(a)) is held too.
// Checked TWICE, each time under the order's row lock: in the SENDING commit (attempts.repository,
// no attempt is created) and again in the signing transaction right before the message is signed
// (ton-transfer.repository storeIn: the attempt is FAILED, the order HELD). The SAME order's
// earlier payouts are not judged here: the signing gate does that (ton-sign-guards
// earlierLivePayout, expiredProvenUnsent), so an order may re-sign its own EXPIRED payload.
// Why the signing-time check is enough (commit order, not a lock): an order's attempt, with the
// hash and the request id on its request, is COMMITTED by its SENDING transaction before its
// signing transaction starts. Of two orders A and B with one payload, say A's signing-time look
// ran first; B's look runs later, after A's SENDING commit, so it sees A's attempt (in any state)
// and holds B. At most one of them ever signs, whatever the wallets, locks or timing (SAFETY).
// The first check, taken after lockPayloadKeys (stage 2 fix round 2), gives LIVENESS: two orders of
// one link reaching SENDING at the same moment are serialized there, so the second is held before
// any attempt and the first one signs (without the lock both could commit SENDING and then hold
// each other at signing: safe, but nobody served). The partial unique index of migration 13
// ("TonTransfer_order_payloadHash_active_key") stays the database fence behind both (turned into
// the same hold, ton-db-errors).
// Speed: a payload hash is one purchase's (a handful of rows); the JSON lookups cannot use an
// index — fine at launch size; the expression indexes are backlog (CR #2 / #10, owner asks first).

/** Fragment's request id stored on an attempt's request, or null (not Fragment, an older row). */
export function fragmentReqIdOf(request: unknown): string | null {
  return fragmentStringAt(request, FRAGMENT_REQ_ID_PATH);
}

/** The normalized one-Ref-one-order key of a comment's Ref (SA L-2: case never makes two Refs). */
export function fragmentRefKey(ref: string): string {
  return ref.toLowerCase();
}

/** The normalized Ref key stored on an attempt's request, or null (not Fragment, an older row). */
export function fragmentRefKeyOf(request: unknown): string | null {
  return fragmentStringAt(request, FRAGMENT_REF_KEY_PATH);
}

function fragmentStringAt(request: unknown, path: readonly string[]): string | null {
  let value: unknown = request;
  for (const key of path) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    value = Reflect.get(value, key);
  }
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Stage 2 fix round 2 (liveness of the money path): the SENDING commit takes a transaction-scoped
 * advisory lock per key (payload hash, Fragment request id, then its Ref: always this order, so keys
 * never deadlock) BEFORE its duplicate check. Two orders of one link that reach SENDING at the same
 * moment are then serialized: the second one's check sees the first one's committed attempt and is
 * held before any attempt (core hold), so exactly one of them goes on to sign. Without it both
 * could commit SENDING and hold each other at signing (safe, but nobody served).
 * READ COMMITTED is required (Postgres' default and the worker's): the waiting transaction's
 * duplicate read must see the first one's commit; under REPEATABLE READ its snapshot is older.
 */
export async function lockPayloadKeys(
  tx: Pick<Tx, '$executeRaw'>,
  payloadHash: string,
  reqId: string | null,
  refKey: string | null,
): Promise<void> {
  const hashKey = `ggpin:payload:${payloadHash}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${hashKey}))`;
  if (reqId !== null) {
    const reqKey = `ggpin:fragment-req:${reqId}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${reqKey}))`;
  }
  if (refKey !== null) {
    const lockKey = `ggpin:fragment-ref:${refKey}`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
  }
}

/** True when another order's attempt (hash, request id or Ref) or ORDER transfer has this payload. */
export async function duplicatePayload(
  tx: Pick<Tx, 'fulfillmentAttempt' | 'tonTransfer'>,
  orderId: string,
  payloadHash: string,
  reqId: string | null,
  refKey: string | null,
): Promise<boolean> {
  const keys: Prisma.FulfillmentAttemptWhereInput[] = [
    { request: { path: [TON_PAYLOAD_HASH_KEY], equals: payloadHash } },
  ];
  if (reqId !== null) keys.push({ request: { path: FRAGMENT_REQ_ID_PATH, equals: reqId } });
  if (refKey !== null) keys.push({ request: { path: FRAGMENT_REF_KEY_PATH, equals: refKey } });
  const attempt = await tx.fulfillmentAttempt.findFirst({
    where: { orderId: { not: orderId }, OR: keys },
    select: { id: true },
  });
  if (attempt !== null) return true;
  const transfer = await tx.tonTransfer.findFirst({
    where: { purpose: 'ORDER', payloadHash, attempt: { orderId: { not: orderId } } },
    select: { id: true },
  });
  return transfer !== null;
}
