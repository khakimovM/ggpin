import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import { quarantineOrderAfterRestore, sumBalance } from '@repo/db';
import { QUEUES, tiyinToSom } from '@repo/shared';
import type { Queue } from 'bullmq';
import { sentCodeFor } from '../../common/admin/owner-otp/__tests__/owner-otp.testing';
import { OwnerOtpVerifier } from '../../common/admin/owner-otp/owner-otp.verifier';
import {
  PRICE_TIYIN,
  buildOrdersCatalog,
  insertPaidOrder,
  insertQuote,
  type OrdersCatalog,
} from '../../modules/orders/__tests__/orders-e2e.fixtures';
import type { OperatorChannel } from '../../modules/orders/admin/operator-channel';
import { OrderQuarantineRepository } from '../../modules/orders/admin/order-quarantine.repository';
import { OrderRestoreDeliverService } from '../../modules/orders/admin/order-restore-deliver.service';
import { ACTOR, useOpsE2e } from './ops-e2e.harness';

// order:deliver-after-restore on the real database (owner decision 2026-12-04): a quarantined order
// that was delivered after the restore point becomes DELIVERED with the owner's evidence, in ONE
// transaction (re-created CONFIRMED attempt, AuditLog, OrderEvent); no money, no message, no reward
// (none exists before phase 10); the owner's code always; one piece of evidence = one order.

const t = useOpsE2e();
const REASON = 'Fragment history shows the stars delivered';
const WHO = ['--reason', REASON, '--operator', ACTOR.operator];
let catalog: OrdersCatalog;

beforeAll(async () => {
  catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
});

function fields(out: readonly string[]): Record<string, string> {
  const all: Record<string, string> = {};
  for (const line of out) {
    const at = line.indexOf('=');
    if (at > 0) all[line.slice(0, at)] = line.slice(at + 1);
  }
  return all;
}

/** A PAID order of a buyer who has an inviter, parked by the restore quarantine. */
async function quarantinedOrder(): Promise<{
  orderId: string;
  buyerId: string;
  inviterId: string;
}> {
  const inviterId = await t.user();
  const buyerId = await t.user();
  await t.db().user.update({ where: { id: buyerId }, data: { referredById: inviterId } });
  const { orderId } = await insertPaidOrder(t.db(), await insertQuote(t.db(), catalog, buyerId));
  await t.db().$transaction((tx) =>
    quarantineOrderAfterRestore(tx, {
      orderId,
      operator: { type: 'CLI', id: ACTOR.operator, ip: null, osUser: null, otpVerified: true },
      reason: 'restored from the 03:00 dump',
      before: null,
    }),
  );
  return { orderId, buyerId, inviterId };
}

const hash = () => randomBytes(32).toString('hex');
const argvOf = (orderId: string, evidence: readonly string[]) => [
  'order:deliver-after-restore',
  orderId,
  ...evidence,
  ...WHO,
];
const target = (orderId: string) => `order ${orderId} restore-deliver`;
const notifyCount = () =>
  t
    .app()
    .get<Queue>(getQueueToken(QUEUES.NOTIFY))
    .getJobCountByTypes('waiting', 'delayed', 'prioritized', 'active');
const deliverAudits = (orderId: string) =>
  t.db().auditLog.findMany({ where: { targetId: orderId, action: 'ORDER_RESTORE_DELIVER' } });
const statusOf = async (orderId: string) =>
  (await t.db().order.findUniqueOrThrow({ where: { id: orderId } })).status;

describe('order:deliver-after-restore (real Postgres)', () => {
  it('not the owner, no code, a wrong code: nothing is written', async () => {
    const { orderId } = await quarantinedOrder();
    const argv = argvOf(orderId, ['--ton-tx', hash()]);
    const som = tiyinToSom(PRICE_TIYIN);
    for (const answers of [[som, ''], ['1'], [som, '000000']]) {
      expect((await t.run(argv, answers)).code).toBe(1);
    }
    const lookAlike = Object.freeze({ kind: 'CLI' }) as unknown as OperatorChannel;
    const notOwner = new OrderRestoreDeliverService(
      t.app().get(OrderQuarantineRepository),
      t.app().get(OwnerOtpVerifier),
      lookAlike,
    );
    await expect(
      notOwner.deliver({ orderId, tonTx: hash(), reason: REASON, operator: ACTOR.operator }),
    ).rejects.toMatchObject({ details: { field: 'actor', reason: 'OWNER_REQUIRED' } });
    expect(await statusOf(orderId)).toBe('NEEDS_REVIEW');
    expect(await deliverAudits(orderId)).toEqual([]);
  });

  it('with the code: DELIVERED, the attempt and the audit row; no money, no message, no reward; a re-run writes nothing', async () => {
    const { orderId, buyerId, inviterId } = await quarantinedOrder();
    const txHash = hash();
    const notifyBefore = await notifyCount();
    const argv = argvOf(orderId, ['--ton-tx', txHash.toUpperCase()]);

    const first = await t.run(argv, [
      tiyinToSom(PRICE_TIYIN),
      () => sentCodeFor(t.app(), target(orderId)),
    ]);
    expect(first.err).toEqual([]);
    expect(first.code).toBe(0);
    expect(first.asked).toHaveLength(2);
    expect(fields(first.out)).toMatchObject({ applied: 'true', evidence: `ton:${txHash}` });
    expect(await statusOf(orderId)).toBe('DELIVERED');
    const attempt = await t.db().fulfillmentAttempt.findFirstOrThrow({
      where: { orderId, adapter: 'RESTORE_EVIDENCE' },
    });
    expect([attempt.status, attempt.externalRef]).toEqual(['CONFIRMED', `ton:${txHash}`]);
    const audits = await deliverAudits(orderId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorType: 'CLI', actorId: null, reason: REASON });
    expect(audits[0]?.after).toMatchObject({ attemptId: attempt.id, otpVerified: true });
    // No money and no reward: the buyer is still debited, the inviter got nothing.
    expect(await sumBalance(t.db(), buyerId)).toBe(-PRICE_TIYIN);
    expect(await sumBalance(t.db(), inviterId)).toBe(0n);
    expect(await t.db().coinEntry.count({ where: { userId: buyerId } })).toBe(0);
    expect(await notifyCount()).toBe(notifyBefore);

    const again = await t.run(argv);
    expect(again.code).toBe(0);
    expect(again.asked).toEqual([]);
    expect(fields(again.out)).toMatchObject({ applied: 'false' });
    expect(await deliverAudits(orderId)).toHaveLength(1);
  });

  it('the same transaction on another order is refused (one piece of evidence = one order)', async () => {
    const txHash = hash();
    const first = await quarantinedOrder();
    const ok = await t.run(argvOf(first.orderId, ['--ton-tx', txHash]), [
      tiyinToSom(PRICE_TIYIN),
      () => sentCodeFor(t.app(), target(first.orderId)),
    ]);
    expect(ok.code).toBe(0);
    const second = await quarantinedOrder();
    const refused = await t.run(argvOf(second.orderId, ['--ton-tx', txHash]), [
      tiyinToSom(PRICE_TIYIN),
      () => sentCodeFor(t.app(), target(second.orderId)),
    ]);
    expect(refused.code).toBe(1);
    expect(refused.err.join('\n')).toContain('EVIDENCE_USED');
    expect(await statusOf(second.orderId)).toBe('NEEDS_REVIEW');
    expect(await deliverAudits(second.orderId)).toEqual([]);
  });

  it('Fragment evidence; a malformed or double one is a refusal before any question', async () => {
    const { orderId } = await quarantinedOrder();
    for (const evidence of [
      ['--ton-tx', 'not-a-hash'],
      ['--ton-tx', hash(), '--fragment-ref', 'req-1234'],
      [],
    ]) {
      const bad = await t.run(argvOf(orderId, evidence));
      expect(bad.code).toBe(1);
      expect(bad.asked).toEqual([]);
    }
    const ref = `req-${randomBytes(5).toString('hex')}`;
    const ok = await t.run(argvOf(orderId, ['--fragment-ref', ref]), [
      tiyinToSom(PRICE_TIYIN),
      () => sentCodeFor(t.app(), target(orderId)),
    ]);
    expect(ok.code).toBe(0);
    expect(fields(ok.out)).toMatchObject({ applied: 'true', evidence: `fragment:${ref}` });
  });
});
