import type { Prisma } from '../src/index';
import { db } from './client';
import { NOW } from './order-fixtures';

// S12 gate (Q-13): the owner's TON_BOUNCED refund is bound to the attempt's `ton.bounce` fact, and
// only once an expiry witness verified it (`verifiedBy`, written by the worker's reconciler). The
// tests write that fact by hand, as the worker would, matching the proof they then carry.

interface BounceProof {
  readonly txHash: string | null;
  readonly txLt: string;
  readonly returnTxHash: string;
  readonly returnLt: string;
  readonly returnedNanoTon: string;
}

function objectOf(value: Prisma.JsonValue | null | undefined): Prisma.JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value : {};
}

/** Records the proof's bounce on the transfer's attempt; `witnessed` adds `verifiedBy`. */
export async function recordBounce(
  transferId: string,
  proof: BounceProof,
  witnessed = true,
): Promise<void> {
  const { attemptId } = await db.tonTransfer.findUniqueOrThrow({
    where: { id: transferId },
    select: { attemptId: true },
  });
  if (attemptId === null) throw new Error(`transfer ${transferId} has no attempt`);
  const { response } = await db.fulfillmentAttempt.findUniqueOrThrow({
    where: { id: attemptId },
    select: { response: true },
  });
  const { returnTxHash, returnLt } = proof;
  const verifiedBy = { witnesses: 1, returnTxHash, returnLt, checkedAt: NOW.toISOString() };
  const bounce = {
    txHash: proof.txHash,
    txLt: proof.txLt,
    returnTxHash,
    returnLt,
    returnedNanoTon: proof.returnedNanoTon,
    ...(witnessed ? { verifiedBy } : {}),
  };
  const outer = objectOf(response);
  await db.fulfillmentAttempt.update({
    where: { id: attemptId },
    data: { response: { ...outer, ton: { ...objectOf(outer['ton']), bounce } } },
  });
}
