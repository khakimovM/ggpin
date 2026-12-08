import type { NotifyJob } from '@repo/shared';
import { fragmentReqIdOf } from '../../ton/ton-duplicate-payload';
import { TON_SIGN_HOLD_NOTE } from '../../ton/ton-sign-guards';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import * as steps from '../fulfill-steps';
import { attemptsOf, orderRow, transfersOf } from './fulfill-e2e.fixtures';
import { useFulfillE2e, type FulfillInstance } from './fulfill-e2e.harness';
import { hex64, useDuplicateKit } from './fulfill-duplicate.e2e-kit';

// Delta CR on S8 delta 2: the Fragment request id is a second key of "one link = one order" (#2),
// a TON-paid order whose payload hash cannot be read is held before any attempt (#4), and the
// signing-time hold under a rerun, the SELFTEST exemption and a real race of two orders (#8).

const t = useFulfillE2e();
const kit = useDuplicateKit(t);

const run = (worker: FulfillInstance, orderId: string) =>
  worker.service.run(orderId, { finalAttempt: false });

const heldAlert = (orderId: string, attemptId: string): NotifyJob => ({
  kind: 'OWNER_ALERT',
  alert: 'held',
  refId: `${orderId}_${attemptId}`,
});

describe('fulfill-order: one Fragment request id = one order (delta CR #2)', () => {
  it("another order's attempt with the same request id (other payload): HELD before any attempt", async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneReqId();
    const first = await t.order();
    await expect(run(worker, first.orderId)).resolves.toBe('DONE');
    expect((await orderRow(t.db, first.orderId)).status).toBe('DELIVERED');

    const second = await t.order();
    await expect(run(worker, second.orderId)).resolves.toBe('DONE');
    await kit.expectCoreHold(second.orderId);
    // The simulator gives every order its own payload: only the request id tied the two.
    const [paid] = await attemptsOf(t.db, first.orderId);
    expect(fragmentReqIdOf(paid?.request)).toMatch(/^req-/);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('the signing-time check: the request id written by another order AFTER our SENDING commit', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneReqId();
    const other = await t.order();
    const order = await t.order();
    // Another order's attempt with this request id and its OWN payload hash, no transfer.
    worker.hooks.afterSendingFn = () => kit.earlierPayoutOf(other.orderId, 'ATTEMPT_ONLY', true);
    await expect(run(worker, order.orderId)).resolves.toBe('DONE');
    await kit.expectHeldNoTransfer(order.orderId);
    expect(await kit.holdNote(order.orderId)).toBe(TON_SIGN_HOLD_NOTE);
    expect((await attemptsOf(t.db, order.orderId)).map((a) => [a.status, a.error])).toEqual([
      ['FAILED', 'DUPLICATE_PAYLOAD'],
    ]);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });
});

// Owner 2026-12-08 (CR #2 / SA L-5, SA L-2): the payment comment's Ref is Fragment's own, not the
// request id, so it is a third key: another request id and another payload hash, the same Ref
// (in any case) on two orders -> the second is held before any attempt.
describe('fulfill-order: one Fragment Ref = one order', () => {
  it.each([
    ['the same Ref', false],
    ['the same Ref in another case', true],
  ])('%s, other request id and hash: the second order is HELD', async (_, caseVariant) => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneRef(caseVariant);
    const first = await t.order();
    await expect(run(worker, first.orderId)).resolves.toBe('DONE');
    expect((await orderRow(t.db, first.orderId)).status).toBe('DELIVERED');

    const second = await t.order();
    await expect(run(worker, second.orderId)).resolves.toBe('DONE');
    await kit.expectCoreHold(second.orderId);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });
});

describe('fulfill-order: the payload key cannot fail open (delta CR #4, #8)', () => {
  it('a TON-paid order whose payload hash cannot be read: HELD ADAPTER_ERROR, no attempt', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    jest.spyOn(steps, 'payloadHashFor').mockReturnValue(undefined);
    const order = await t.order();
    await expect(run(worker, order.orderId)).resolves.toBe('DONE');
    await kit.expectCoreHold(order.orderId, 'the TON payload hash cannot be read');
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it('a signing-time hold, then the job runs again: no new attempt, nothing sent, the same notice', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    const other = await t.order();
    const order = await t.order();
    worker.hooks.afterSendingFn = () => kit.earlierPayoutOf(other.orderId, 'EXPIRED');
    await expect(run(worker, order.orderId)).resolves.toBe('DONE');
    worker.hooks.afterSendingFn = () => Promise.resolve();
    const [attempt] = await attemptsOf(t.db, order.orderId);
    const alert = heldAlert(order.orderId, attempt?.id ?? '');
    expect(await t.hasJob(alert)).toBe(true);
    // The first enqueue may have been lost: the rerun sends the hold's notice again, same id.
    await t.dropJob(alert);
    await expect(run(worker, order.orderId)).resolves.toBe('REPLAYED');
    expect(await t.hasJob(alert)).toBe(true);
    expect((await attemptsOf(t.db, order.orderId)).map((a) => a.id)).toEqual([attempt?.id]);
    expect((await orderRow(t.db, order.orderId)).status).toBe('HELD');
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it("a SELFTEST transfer with the order's payload does not block it (ORDER transfers only)", async () => {
    await t.db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
      await tx.tonTransfer.create({
        data: {
          purpose: 'SELFTEST',
          network: 'testnet',
          walletAddress: `0:${hex64()}`,
          seqno: 1,
          validUntil: new Date(Date.now() - 3_600_000),
          toAddress: `0:${hex64()}`,
          amountNanoTon: 10_000_000n,
          payloadHash: kit.linkHash(),
          extMsgHash: hex64(),
          bocBase64: 'te6cckE=',
          status: 'CONFIRMED',
          txHash: hex64(),
          txLt: 7n,
          confirmedAt: new Date(),
        },
      });
    });
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    const order = await t.order();
    await expect(run(worker, order.orderId)).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('DELIVERED');
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('two orders with one payload at the same moment: exactly one signs, the other is HELD', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    const a = await t.order();
    const b = await t.order();
    // A loser may only be told to retry (WALLET_BUSY): its job runs again, as BullMQ would.
    await Promise.allSettled([run(worker, a.orderId), run(worker, b.orderId)]);
    const statusOf = async (id: string) => (await orderRow(t.db, id)).status;
    for (const id of [a.orderId, b.orderId]) {
      for (let again = 0; again < 3 && (await statusOf(id)) === 'PROCESSING'; again += 1) {
        await run(worker, id).catch(() => 'RETRY');
      }
    }
    const statuses = [await statusOf(a.orderId), await statusOf(b.orderId)];
    expect([...statuses].sort()).toEqual(['DELIVERED', 'HELD']);
    const held = statuses[0] === 'HELD' ? a.orderId : b.orderId;
    expect((await orderRow(t.db, held)).statusReason).toBe('ADAPTER_ERROR');
    const transfers = [
      ...(await transfersOf(t.db, a.orderId)),
      ...(await transfersOf(t.db, b.orderId)),
    ];
    expect(transfers).toHaveLength(1);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
    expect(t.executedOnChain()).toBe(1);
  });
});
