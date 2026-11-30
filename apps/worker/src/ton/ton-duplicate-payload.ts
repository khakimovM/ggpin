import type { Prisma, Tx } from '@repo/db';

/** The attempt request key that holds the TON payload's cell hash (fulfill-fresh writes it). */
export const TON_PAYLOAD_HASH_KEY = 'tonPayloadHash';

/** Where a Fragment attempt's request keeps Fragment's request id (fragment-payout.ts). */
const FRAGMENT_REQ_ID_PATH = ['fragment', 'reqId'];

// One payload hash belongs to ONE order (S8 round 2, owner 2026-11-30, SA M-2; delta re-review:
// the head session's rule), and so does one Fragment request id (delta CR #2): a link's payload
// and its request id belong to one purchase. There is no lawful reason for either on two orders:
// a confused provider, a replayed answer or a bug of ours. So ANY other order's attempt (its
// `request.tonPayloadHash` or `request.fragment.reqId`) or ORDER transfer with this hash blocks,
// whatever its status: an EXPIRED transfer may still get its late chain fact (the reconciler's
// 72 h window) after we looked, and "provably unpaid now" is not "unpaid". Blocking too much costs
// a HELD order (the owner looks), never money. Without a request id (not a Fragment attempt, an
// older row) only the hash is compared.
// Checked TWICE, each time under the order's row lock: in the SENDING commit (attempts.repository,
// no attempt is created) and again in the signing transaction right before the message is signed
// (ton-transfer.repository storeIn: the attempt is FAILED, the order HELD). The SAME order's
// earlier payouts are not judged here: the signing gate does that (ton-sign-guards
// earlierLivePayout, expiredProvenUnsent), so an order may re-sign its own EXPIRED payload.
// Why the signing-time check is enough (commit order, not a lock): an order's attempt, with the
// hash and the request id on its request, is COMMITTED by its SENDING transaction before its
// signing transaction starts. Of two orders A and B with one payload, say A's signing-time look
// ran first; B's look runs later, after A's SENDING commit, so it sees A's attempt (in any state)
// and holds B. At most one of them ever signs, whatever the wallets, locks or timing. The first
// check only spares an attempt row. The partial unique index of migration 13
// ("TonTransfer_order_payloadHash_active_key") stays the database fence behind both (turned into
// the same hold, ton-db-errors).
// Speed: a payload hash is one purchase's (a handful of rows); the lookups cannot use the partial
// index — fine at launch size (stage-2 backlog, CR #2).

/** Fragment's request id stored on an attempt's request, or null (not Fragment, an older row). */
export function fragmentReqIdOf(request: unknown): string | null {
  let value: unknown = request;
  for (const key of FRAGMENT_REQ_ID_PATH) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
    value = Reflect.get(value, key);
  }
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** True when another order's attempt (hash or request id) or ORDER transfer has this payload. */
export async function duplicatePayload(
  tx: Pick<Tx, 'fulfillmentAttempt' | 'tonTransfer'>,
  orderId: string,
  payloadHash: string,
  reqId: string | null,
): Promise<boolean> {
  const keys: Prisma.FulfillmentAttemptWhereInput[] = [
    { request: { path: [TON_PAYLOAD_HASH_KEY], equals: payloadHash } },
  ];
  if (reqId !== null) keys.push({ request: { path: FRAGMENT_REQ_ID_PATH, equals: reqId } });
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
