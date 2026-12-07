import { beforeEach, describe, expect, it } from 'vitest';
import { StaleOrderStateError, deliverQuarantinedOrder } from '../src/index';
import { db } from './client';
import {
  OPERATOR,
  addAttempt,
  addTransfer,
  captureError,
  moveAttempt,
  orderIn,
  statusOf,
  tonTxProof,
} from './order-fixtures';
import { resolve } from './order-resolve';
import { QUARANTINE_OPERATOR, quarantineNow } from './quarantine-fixtures';
import {
  BONUS_OF_FACTORY_ORDER,
  COINS_OF_FACTORY_ORDER,
  inviterAndBuyer,
  processingOrder,
  rewardRows,
  setPromoSettings,
} from './reward-fixtures';

// The restore quarantine (D-85) meets the delivery rewards (phase 10 S3, D-79): an order the
// quarantine parked and the owner then delivers (order:deliver-after-restore, or order:resolve
// --delivered with an attempt the restore kept) gets its rewards exactly like any other delivery,
// in the same transaction, through the one hook in applyTransition: one decision, one bonus, one
// cashback. A second run writes nothing more.

beforeEach(() => setPromoSettings());

const deliverAfterRestore = (orderId: string, ref: string) =>
  db.$transaction((tx) =>
    deliverQuarantinedOrder(tx, {
      orderId,
      evidence: { kind: 'FRAGMENT', ref },
      operator: QUARANTINE_OPERATOR,
      reason: 'Fragment shows it delivered',
    }),
  );

describe('restore quarantine exits to DELIVERED grant the delivery rewards once', () => {
  it('order:deliver-after-restore: one decision, one bonus, one cashback; the re-run writes nothing', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await orderIn(buyer, 'QUEUED');
    await quarantineNow(order.id);
    const ref = `req-rw-${order.id}`;

    const first = await deliverAfterRestore(order.id, ref);
    expect(first.applied).toBe(true);
    const rows = await rewardRows(order.id);
    expect(rows.reward).toMatchObject({
      buyerId: buyer.id,
      referrerId: inviter.id,
      referralTiyin: BONUS_OF_FACTORY_ORDER,
      cashbackCoins: COINS_OF_FACTORY_ORDER,
      skipReason: null,
    });
    expect(rows.bonus).toMatchObject([{ userId: inviter.id, amountTiyin: BONUS_OF_FACTORY_ORDER }]);
    expect(rows.cashback).toMatchObject([{ userId: buyer.id, coins: COINS_OF_FACTORY_ORDER }]);

    const again = await deliverAfterRestore(order.id, ref);
    expect(again).toMatchObject({ applied: false, auditId: null, attemptId: first.attemptId });
    expect(await rewardRows(order.id)).toEqual(rows);
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });

  it('order:resolve --delivered of a quarantined order with a kept attempt: rewards once; a second resolve is refused and writes nothing', async () => {
    const { inviter, buyer } = await inviterAndBuyer();
    const order = await processingOrder(buyer);
    const attempt = await addAttempt(order.id, 'SENDING');
    const transfer = await addTransfer(attempt.id, 'CONFIRMED');
    await moveAttempt(attempt.id, 'UNKNOWN');
    await quarantineNow(order.id);
    const input = {
      orderId: order.id,
      to: 'DELIVERED',
      proof: tonTxProof(transfer),
      resolver: OPERATOR,
      acknowledgements: ['RESTORE_CHECKED'],
    } as const;

    await resolve(input);
    const rows = await rewardRows(order.id);
    expect(rows.reward).toMatchObject({ referrerId: inviter.id, skipReason: null });
    expect(rows.bonus).toMatchObject([{ userId: inviter.id, amountTiyin: BONUS_OF_FACTORY_ORDER }]);
    expect(rows.cashback).toMatchObject([{ userId: buyer.id, coins: COINS_OF_FACTORY_ORDER }]);

    expect(await captureError(resolve(input))).toBeInstanceOf(StaleOrderStateError);
    expect(await rewardRows(order.id)).toEqual(rows);
    expect(await statusOf(order.id)).toBe('DELIVERED');
  });
});
