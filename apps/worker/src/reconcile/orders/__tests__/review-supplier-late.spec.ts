import { Logger } from '@nestjs/common';
import type { SupplierStatusProof } from '@repo/shared';
import type { SupplierLateStatus } from '../../../fulfillment/supplier-late-status';
import type { TonHotWalletAddress, TonTiming } from '../../../ton/ton-tokens';
import type { OrderReconcileRepository } from '../order-reconcile.repository';
import type { ReconcileNotifier } from '../reconcile-notifier';
import type { ReconcileOrderLock } from '../reconcile-order-lock';
import type { ReviewAttempt } from '../review-evidence';
import { evidenceKey } from '../review-evidence';
import type { ReviewResolver } from '../review-resolver';
import { ReviewSweepStep } from '../review-sweep.step';
import { WALLET, attempt, transfer } from './review-fixtures';

// D-108 (4): the review step acts on a supplier's LATE final status, and only for an order that no
// TON transfer paid for; it resolves through the one writer, with the evidence it decided on.

const PROOF: SupplierStatusProof = {
  kind: 'SUPPLIER_STATUS',
  adapter: 'SIM_GAMES',
  supplierOrderId: 'ORD-1',
  status: 'COMPLETED',
  observedAt: '2026-12-15T11:00:00.000Z',
  reason: 'the supplier reported the final status of this order',
};

beforeEach(() => jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

function sweep(
  attempts: readonly ReviewAttempt[],
  proof: SupplierStatusProof | null,
  ids: readonly string[] = ['order1'],
) {
  const proofOf = jest.fn((_orderId: string) => Promise.resolve(proof));
  const beginTick = jest.fn();
  // Reversed, to see whose order the step follows.
  const fairOrder = (page: readonly unknown[]) => [...page].reverse();
  const resolve = jest.fn((_id: string, resolution: { to: string }, _evidence: string) =>
    Promise.resolve({
      result: {
        to: resolution.to,
        userId: 'user1',
        refund: resolution.to === 'FAILED' ? { outcome: 'REFUNDED' } : null,
      },
      auditId: 'audit1',
    }),
  );
  const run = jest.fn((_plan: unknown) => Promise.resolve());
  const step = new ReviewSweepStep(
    {
      reviewPage: () => Promise.resolve(ids.map((id) => ({ id, createdAt: new Date() }))),
      payoutOf: () => Promise.resolve(attempts),
    } as unknown as OrderReconcileRepository,
    { resolve } as unknown as ReviewResolver,
    { run, alert: jest.fn() } as unknown as ReconcileNotifier,
    {
      run: async (_id: string, fn: () => Promise<unknown>) => ({ busy: false, value: await fn() }),
    } as unknown as ReconcileOrderLock,
    { network: 'testnet', rawAddress: WALLET } as TonHotWalletAddress,
    { expiryGapSec: 30 } as TonTiming,
    { proofOf, beginTick, fairOrder } as unknown as SupplierLateStatus,
  );
  return { step, proofOf, beginTick, resolve, run };
}

const supplier = [attempt(null, { supplierOrderId: 'ORD-1' })];

it.each([
  ['COMPLETED', 'DELIVERED', 'delivered'],
  ['FAILED', 'FAILED', 'refunded'],
  ['REFUNDED', 'FAILED', 'refunded'],
] as const)('%s -> %s, resolved once on the evidence read before', async (status, to, outcome) => {
  const proof = { ...PROOF, status };
  const t = sweep(supplier, proof);
  const report = await t.step.run({ nowMs: Date.now() });
  expect(t.beginTick).toHaveBeenCalledTimes(1);
  expect(t.resolve).toHaveBeenCalledTimes(1);
  expect(t.resolve).toHaveBeenCalledWith('order1', { to, proof }, evidenceKey(supplier));
  expect(report).toMatchObject({ counts: { [outcome]: 1 }, ids: ['order1'] });
  expect(t.run).toHaveBeenCalledTimes(1);
});

it('nothing final: the order stays with the owner', async () => {
  const t = sweep(supplier, null);
  const report = await t.step.run({ nowMs: Date.now() });
  expect(report.counts).toEqual({ 'skip:NO_TRANSFER': 1 });
  expect(t.resolve).not.toHaveBeenCalled();
});

it('asks in the fair order, and every order of the page (Y-6)', async () => {
  const t = sweep(supplier, null, ['old', 'middle', 'new']);
  await t.step.run({ nowMs: Date.now() });
  expect(t.proofOf.mock.calls).toEqual([['new'], ['middle'], ['old']]);
});

it('an order with a TON transfer never asks a supplier', async () => {
  const t = sweep([attempt(transfer({ status: 'BROADCAST' }))], PROOF);
  await t.step.run({ nowMs: Date.now() });
  expect(t.proofOf).not.toHaveBeenCalled();
  expect(t.resolve).not.toHaveBeenCalled();
});

it('the evidence names the supplier order: another id rolls the resolution back', () => {
  const [before] = supplier;
  if (before === undefined) throw new Error('no attempt');
  expect(evidenceKey([{ ...before, supplierOrderId: 'ORD-2' }])).not.toBe(evidenceKey([before]));
});
