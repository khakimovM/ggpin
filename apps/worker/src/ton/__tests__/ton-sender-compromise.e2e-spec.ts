import type { PrismaClient } from '@repo/db';
import {
  COMPROMISE_FINDING,
  COMPROMISE_PROOF_KIND,
  TON_WALLET_AUDIT_TARGET,
  TON_WALLET_ROTATED_ACTION,
  parseMajor,
} from '@repo/shared';
import { randomBytes } from 'node:crypto';
import { latestHeldAtMs } from '../held-at';
import type { StoreRequest } from '../ton-transfer.repository';
import { compromisedNotices } from '../ton-wallet-compromise';
import { payRequest, payee, rowsOf } from './ton-e2e.fixtures';
import { WALLET_BALANCE, useTonE2e } from './ton-e2e.harness';

// K8 on the real database and the in-memory chain: while an owner's SENT_ELSEWHERE resolution is
// open, the signing transaction signs nothing (no transfer, sendBoc never called): the ORDER payout
// is HELD (attempt FAILED WALLET_COMPROMISED, order ADAPTER_ERROR) with the critical alert, and the
// self-test is refused. Once the owner's TON_WALLET_ROTATED row closes it, payouts are signed
// again, except with a wallet that signed an incident's transfer (closed or not).
// Every incident this file writes is closed in a `finally`: an open one would hold every payout of
// the later suites on this database (that is the guard's job).

const t = useTonE2e({ compromiseExpected: true });
const TON = (major: string): bigint => parseMajor('TON', major);
const fakeId = (): string => `k8${randomBytes(12).toString('hex')}`;

/** An owner's SENT_ELSEWHERE resolution (the row needs-review-resolve.ts writes), its id. */
async function openIncident(db: PrismaClient, transferId: string): Promise<string> {
  const row = await db.auditLog.create({
    data: {
      actorType: 'CLI',
      action: 'ORDER_REVIEW_RESOLVE',
      targetType: 'Order',
      targetId: fakeId(),
      before: { status: 'NEEDS_REVIEW' },
      after: {
        proof: { kind: COMPROMISE_PROOF_KIND, transferId, finding: COMPROMISE_FINDING },
        resolver: 'operator',
      },
      reason: 'e2e: K8 incident',
    },
    select: { id: true },
  });
  return row.id;
}

/** The owner's ton:wallet-rotated row closing `auditIds` (what the api CLI writes). */
async function closeIncidents(
  db: PrismaClient,
  auditIds: readonly string[],
  actorType: 'CLI' | 'SYSTEM' = 'CLI',
): Promise<void> {
  await db.auditLog.create({
    data: {
      actorType,
      action: TON_WALLET_ROTATED_ACTION,
      targetType: TON_WALLET_AUDIT_TARGET,
      targetId: `0:${randomBytes(32).toString('hex')}`,
      after: { closedAuditIds: [...auditIds] },
      reason: 'e2e: K8 rotation',
    },
  });
}

describe('TON payout: an open SENT_ELSEWHERE incident stops every signature (K8)', () => {
  it('HELD, nothing signed or broadcast, the critical alert; closed by the owner: signed again', async () => {
    const transferId = fakeId();
    const auditId = await openIncident(t.db, transferId);
    try {
      const held = await t.order();
      const result = await t.ton.sender.pay(payRequest(held));
      expect(result).toEqual({ status: 'HELD', reason: 'ADAPTER_ERROR' });
      const rows = await rowsOf(t.db, held);
      expect(rows.transfer).toBeNull();
      expect(rows.attempt).toMatchObject({
        status: 'FAILED',
        error: 'WALLET_COMPROMISED',
        externalRef: null,
      });
      expect(rows.order).toMatchObject({ status: 'HELD', statusReason: 'ADAPTER_ERROR' });
      expect(t.gateway.callCount('sendBoc')).toBe(0);
      // K6: the hold's `held` alert is grouped by reason and the HELD event's hour.
      const heldAt = await latestHeldAtMs(t.db, held.orderId);
      await t.expectJobs(compromisedNotices(held.orderId, held.attemptId, transferId, heldAt));
    } finally {
      await closeIncidents(t.db, [auditId]);
    }
    // The owner closed it (ton:wallet-rotated): the next payout is signed and delivered.
    const next = await t.order();
    const paid = await t.ton.sender.pay(payRequest(next));
    expect(paid.status).toBe('DELIVERED');
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('the self-test signs nothing while an incident is open', async () => {
    const auditId = await openIncident(t.db, fakeId());
    let signed = 0;
    const now = Math.floor(Date.now() / 1_000);
    const request: StoreRequest = {
      order: null,
      network: 'testnet',
      walletAddress: t.wallet.rawAddress,
      toAddress: payee(),
      amountNano: TON('0.01'),
      seqno: 0,
      validUntilSec: now + 60,
      limits: { perOrderMaxNano: TON('50'), dailyMaxNano: TON('500') },
      chainTimeSec: now,
      maxSignLagSec: 90,
      sign: () => {
        signed += 1;
        throw new Error('must not sign');
      },
    };
    try {
      expect(await t.ton.transfers.signAndStore(request)).toEqual({
        kind: 'COMPROMISED',
        transferId: expect.any(String) as unknown,
      });
      expect(signed).toBe(0);
    } finally {
      await closeIncidents(t.db, [auditId]);
    }
  });

  it('a wallet that signed an incident transfer stays stopped after the incident is closed', async () => {
    const first = await t.order();
    expect((await t.ton.sender.pay(payRequest(first))).status).toBe('DELIVERED');
    const ours = (await rowsOf(t.db, first)).transfer;
    expect(ours?.walletAddress).toBe(t.wallet.rawAddress);
    const auditId = await openIncident(t.db, ours?.id ?? '');
    await closeIncidents(t.db, [auditId]);
    const next = await t.order();
    expect(await t.ton.sender.pay(payRequest(next))).toEqual({
      status: 'HELD',
      reason: 'ADAPTER_ERROR',
    });
    expect((await rowsOf(t.db, next)).transfer).toBeNull();
    expect(t.gateway.callCount('sendBoc')).toBe(1);
    // Another wallet (this test's is fresh, the next test gets a new one) is not affected.
  });

  it('CR m4 (a): a rotation row that closes A only leaves B open: still nothing signed', async () => {
    const [transferA, transferB] = [fakeId(), fakeId()];
    const a = await openIncident(t.db, transferA);
    const b = await openIncident(t.db, transferB);
    try {
      await closeIncidents(t.db, [a]);
      const held = await t.order();
      expect(await t.ton.sender.pay(payRequest(held))).toEqual({
        status: 'HELD',
        reason: 'ADAPTER_ERROR',
      });
      expect((await rowsOf(t.db, held)).attempt).toMatchObject({ error: 'WALLET_COMPROMISED' });
      expect(t.gateway.callCount('sendBoc')).toBe(0);
      // The critical alert names B, the incident still open.
      const heldAt = await latestHeldAtMs(t.db, held.orderId);
      await t.expectJobs(compromisedNotices(held.orderId, held.attemptId, transferB, heldAt));
    } finally {
      await closeIncidents(t.db, [a, b]);
    }
  });

  it("CR m4 (b): a rotation row that is not the CLI owner's closes nothing", async () => {
    const auditId = await openIncident(t.db, fakeId());
    try {
      await closeIncidents(t.db, [auditId], 'SYSTEM');
      const held = await t.order();
      expect(await t.ton.sender.pay(payRequest(held))).toEqual({
        status: 'HELD',
        reason: 'ADAPTER_ERROR',
      });
      expect(t.gateway.callCount('sendBoc')).toBe(0);
    } finally {
      await closeIncidents(t.db, [auditId]);
    }
  });

  it('CR m4 (c): a closed incident whose transfer another wallet signed does not stop this one', async () => {
    const other = t.newWallet();
    t.gateway.registerWallet(other, WALLET_BALANCE);
    const otherTon = await t.boot({ wallet: other, gateway: t.gateway });
    const first = await t.order();
    expect((await otherTon.sender.pay(payRequest(first))).status).toBe('DELIVERED');
    const theirs = (await rowsOf(t.db, first)).transfer;
    expect(theirs?.walletAddress).toBe(other.rawAddress);
    const auditId = await openIncident(t.db, theirs?.id ?? '');
    await closeIncidents(t.db, [auditId]);
    const next = await t.order();
    expect((await t.ton.sender.pay(payRequest(next))).status).toBe('DELIVERED');
    expect((await rowsOf(t.db, next)).transfer?.walletAddress).toBe(t.wallet.rawAddress);
    expect(t.gateway.callCount('sendBoc')).toBe(2);
  });
});
