import { ReviewProofError, recordedBounceOf, resolveNeedsReview } from '@repo/db';
import { Address, type Transaction } from '@ton/core';
import { withInbound } from '../../../ton/__tests__/ton-bounce-check.fixtures';
import { payRequest, rowsOf } from '../../../ton/__tests__/ton-e2e.fixtures';
import { useTonE2e } from '../../../ton/__tests__/ton-e2e.harness';
import { ledgerOf } from '../../../ton/__tests__/ton-late.e2e-kit';
import type { TonChainWitness } from '../../../ton/ton-gateway';
import type { StepReport } from '../reconcile-step';
import { lateStepOf } from './late-facts.e2e-kit';

// S12 gate (Q-13) on the real database: S5 writes BOUNCED on what the primary source showed; the
// late-facts step reads the return transaction on the primary AND on every expiry witness and adds
// `verifiedBy` to the bounce fact; the owner's TON_BOUNCED refund (@repo/db) needs that. A witness
// that does not list the return transaction, or no witness at all: nothing is written, the proof is
// refused (BOUNCE_UNVERIFIED), the order stays in review and no money moves. Nothing reaches a
// network: the chain is the in-memory fake.

const t = useTonE2e();

const OWNER_CLI = {
  kind: 'operator',
  type: 'CLI',
  id: 'owner-e2e',
  ip: null,
  osUser: 'e2e',
  otpVerified: true,
} as const;

const tick = (witnesses: readonly TonChainWitness[]): Promise<StepReport> =>
  lateStepOf(t, witnesses).run({ nowMs: Date.now() });

/** A second source that reads the same chain but lists no transaction at all. */
function blindWitness(): TonChainWitness {
  return {
    getAccountState: (address) => t.gateway.getAccountState(address),
    getTransactions: () => Promise.resolve([]),
  };
}

/** A second source that reads the same chain but changes every bounced inbound message's amount. */
function alteringWitness(): TonChainWitness {
  const alter = (tx: Transaction): Transaction => {
    const info = tx.inMessage?.info;
    return info?.type === 'internal' && info.bounced
      ? withInbound(tx, { value: { coins: 1n } })
      : tx;
  };
  return {
    getAccountState: (address) => t.gateway.getAccountState(address),
    getTransactions: async (address, page) =>
      (await t.gateway.getTransactions(address, page)).map(alter),
  };
}

/** A payout whose destination bounced it: BOUNCED, NEEDS_REVIEW, the fact on the attempt. */
async function bouncedPayout() {
  const fixture = await t.order();
  await t.db.wallet.create({ data: { userId: fixture.userId } });
  const request = payRequest(fixture);
  t.gateway.destination(Address.parseRaw(request.toAddress), 'BOUNCE');
  expect(await t.ton.sender.pay(request)).toMatchObject({ transferStatus: 'BOUNCED' });
  const rows = await rowsOf(t.db, fixture);
  const bounce = recordedBounceOf(rows.attempt.response);
  const transferId = rows.transfer?.id;
  if (bounce === null || transferId === undefined) throw new Error('no bounce was recorded');
  expect(bounce.verifiedBy).toBeNull();
  // K4 review finding 1: the payee's bounce transaction is recorded by its ref (lt and hash).
  expect(bounce.destinationTxLt).toMatch(/^[1-9]\d*$/);
  expect(bounce.destinationTxHash).toMatch(/^[0-9a-f]{64}$/);
  const proof = {
    kind: 'TON_BOUNCED',
    transferId,
    txHash: bounce.txHash,
    txLt: bounce.txLt,
    returnTxHash: bounce.returnTxHash,
    returnLt: bounce.returnLt,
    returnedNanoTon: bounce.returnedNanoTon,
    reason: 'the value came back to the hot wallet (e2e)',
  } as const;
  const refund = () =>
    t.db.$transaction((tx) =>
      resolveNeedsReview(tx, {
        orderId: fixture.orderId,
        to: 'FAILED',
        proof,
        resolver: OWNER_CLI,
      }),
    );
  return { fixture, transferId, proof, refund };
}

async function expectUnverifiedRefusal(payout: Awaited<ReturnType<typeof bouncedPayout>>) {
  const before = await ledgerOf(t.db, payout.fixture.userId);
  const error: unknown = await payout.refund().catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ReviewProofError);
  expect(error).toMatchObject({ problem: 'BOUNCE_UNVERIFIED' });
  const rows = await rowsOf(t.db, payout.fixture);
  expect([rows.transfer?.status, rows.attempt.status, rows.order.status]).toEqual([
    'BOUNCED',
    'UNKNOWN',
    'NEEDS_REVIEW',
  ]);
  expect(recordedBounceOf(rows.attempt.response)?.verifiedBy).toBeNull();
  expect(await ledgerOf(t.db, payout.fixture.userId)).toEqual(before);
}

describe('LateFactsStep: the witness check of a recorded bounce (S12, Q-13)', () => {
  it('a witness lists the return transaction: verifiedBy written once, then the owner refund passes', async () => {
    const payout = await bouncedPayout();
    // Before the check the owner's proof is refused: one provider's bounce is no refund.
    await expectUnverifiedRefusal(payout);

    const witness = t.gateway.freshConnection();
    expect((await tick([witness])).counts).toEqual({ BOUNCE_WITNESSED: 1 });
    const rows = await rowsOf(t.db, payout.fixture);
    const bounce = recordedBounceOf(rows.attempt.response);
    expect(bounce?.verifiedBy).toEqual({
      witnesses: 1,
      returnTxHash: payout.proof.returnTxHash,
      returnLt: payout.proof.returnLt,
      checkedAt: expect.any(String) as unknown,
    });
    // Only the fact changed: no status, no money.
    expect([rows.transfer?.status, rows.attempt.status, rows.order.status]).toEqual([
      'BOUNCED',
      'UNKNOWN',
      'NEEDS_REVIEW',
    ]);
    // Verified: the walk no longer lists it.
    expect((await tick([witness])).counts).toEqual({});

    const result = await payout.refund();
    expect(result.refund).toMatchObject({ outcome: 'REFUNDED' });
    expect((await rowsOf(t.db, payout.fixture)).order.status).toBe('REFUNDED');
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('an older fact without the payee transaction lt: never verified, stays in review, refund refused', async () => {
    const payout = await bouncedPayout();
    // As S5 wrote it before K4: the payee transaction's hash only.
    await t.db.$executeRaw`UPDATE "FulfillmentAttempt"
      SET response = response #- '{ton,bounce,destinationTxLt}' WHERE id = ${payout.fixture.attemptId}`;
    const older = recordedBounceOf((await rowsOf(t.db, payout.fixture)).attempt.response);
    expect(older?.destinationTxLt).toBeNull();
    // Delta review: the bounced body cannot bind it to THIS payout (one Fragment prefix per
    // product), so it is never proven; a truthful witness changes nothing.
    expect((await tick([t.gateway.freshConnection()])).counts).toEqual({ 'wait:LEGACY_FACT': 1 });
    await expectUnverifiedRefusal(payout);
  });

  it('the witness does not list the return transaction: nothing written, the refund is refused', async () => {
    const payout = await bouncedPayout();
    expect((await tick([blindWitness()])).counts).toEqual({ 'wait:WITNESS_NOT_FOUND': 1 });
    expect((await tick([blindWitness()])).counts).toEqual({ 'wait:WITNESS_NOT_FOUND': 1 });
    await expectUnverifiedRefusal(payout);
  });

  it('a lying witness beside a truthful one: every witness must agree, nothing written', async () => {
    const payout = await bouncedPayout();
    const witnesses = [t.gateway.freshConnection(), blindWitness()];
    expect((await tick(witnesses)).counts).toEqual({ 'wait:WITNESS_NOT_FOUND': 1 });
    await expectUnverifiedRefusal(payout);
  });

  it('a witness lists the same transactions with another content: critical alert, nothing written', async () => {
    const payout = await bouncedPayout();
    expect((await tick([alteringWitness()])).counts).toEqual({ 'wait:WITNESS_DISAGREES': 1 });
    await t.expectJobs([
      { kind: 'ALERT', alert: 'tonBounceWitnessDisagrees', refId: payout.transferId },
    ]);
    await expectUnverifiedRefusal(payout);
  });

  it('no witness configured: nothing can be verified, the refund is refused', async () => {
    const payout = await bouncedPayout();
    expect((await tick([])).counts).toEqual({ 'nothing:NO_WITNESS': 1 });
    await expectUnverifiedRefusal(payout);
  });
});
