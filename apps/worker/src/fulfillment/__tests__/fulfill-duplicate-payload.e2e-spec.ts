import { TON_SIGN_HOLD_NOTE } from '../../ton/ton-sign-guards';
import { PAST_VALID_SEC, SIGN_AT_SEC, pinChain } from '../../ton/__tests__/ton-e2e.harness';
import * as duplicates from '../../ton/ton-duplicate-payload';
import { attemptsOf, orderRow, transfersOf } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { useDuplicateKit, type EarlierPayout } from './fulfill-duplicate.e2e-kit';

// S8 round 2 (security audit M-2, owner 2026-11-30): one payment link is paid once. A payload that
// another order's attempt or transfer carries, in any state, is HELD ADAPTER_ERROR
// (DUPLICATE_PAYLOAD) in the SENDING commit, before any attempt, and again in the signing
// transaction; behind both, the partial unique index of migration 13 refuses the second live ORDER
// transfer (nothing is broadcast). The same order's EXPIRED payload may be signed again.
// The Fragment request id, the fail-closed hash, replays and races: fulfill-duplicate-keys.

const t = useFulfillE2e();
const kit = useDuplicateKit(t);

describe('fulfill-order: one payment link is paid once (S8 round 2, SA M-2)', () => {
  // One payload hash belongs to one order (delta re-review): another order's payload blocks in ANY
  // state. An EXPIRED one may still get its late fact after we looked; a refused attempt or an
  // ONCHAIN_FAILED transfer still means the provider gave this link to another purchase.
  it.each<[EarlierPayout, string]>([
    ['EXPIRED_LATE', 'EXPIRED transfer with a late fact (paid as signed)'],
    ['EXPIRED', 'EXPIRED transfer without a late fact (yet)'],
    ['ONCHAIN_FAILED', 'ONCHAIN_FAILED transfer'],
    ['ATTEMPT_ONLY', 'FAILED attempt without a transfer'],
  ])("another order's %s — %s: HELD, no attempt, nothing sent", async (kind) => {
    const other = await t.order();
    await kit.earlierPayoutOf(other.orderId, kind);
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    const order = await t.order();
    await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    await kit.expectCoreHold(order.orderId);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it("a payload another order's CONFIRMED transfer carries: HELD before any attempt", async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    const first = await t.order();
    await expect(worker.service.run(first.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, first.orderId)).status).toBe('DELIVERED');

    const second = await t.order();
    await expect(worker.service.run(second.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    await kit.expectCoreHold(second.orderId);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it("a payload another order's live SENDING attempt carries (no transfer yet): HELD too", async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    const first = await t.order();
    worker.hooks.afterSendingFn = () => Promise.reject(new Error('the worker died here'));
    await expect(worker.service.run(first.orderId, { finalAttempt: false })).rejects.toThrow(
      'the worker died here',
    );
    await t.kill(worker);

    const next = await kit.bootOneLink();
    const second = await t.order();
    await expect(next.service.run(second.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    await kit.expectCoreHold(second.orderId);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  // Between B's SENDING commit (its check found nothing) and B's signing, A's attempt appears: an
  // EXPIRED transfer (no late fact yet), or a SENDING attempt not signed yet (delta CR #7).
  it.each<[EarlierPayout]>([['EXPIRED'], ['SENDING_ONLY']])(
    "the signing-time check: another order's %s payload written AFTER our SENDING commit: HELD",
    async (kind) => {
      pinChain(t.gateway, 0);
      const worker = await kit.bootOneLink();
      const other = await t.order();
      const order = await t.order();
      worker.hooks.afterSendingFn = () => kit.earlierPayoutOf(other.orderId, kind);
      await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe(
        'DONE',
      );
      await kit.expectHeldNoTransfer(order.orderId);
      expect(await kit.holdNote(order.orderId)).toBe(TON_SIGN_HOLD_NOTE);
      expect((await attemptsOf(t.db, order.orderId)).map((a) => [a.status, a.error])).toEqual([
        ['FAILED', 'DUPLICATE_PAYLOAD'],
      ]);
      expect(t.gateway.callCount('sendBoc')).toBe(0);
    },
  );

  it('the database fence: with both code checks gone, the signing transaction still refuses', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootOneLink();
    const first = await t.order();
    await expect(worker.service.run(first.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    // The mutant "no duplicate check at all" (the SENDING commit and the signing transaction).
    jest.spyOn(duplicates, 'duplicatePayload').mockResolvedValue(false);

    const second = await t.order();
    await expect(worker.service.run(second.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    // The TON module's hold (docs/06 "HELD sabablari", second layer): its fixed note, never a core
    // hold note (fulfill-replay tells the two apart by it); the cause is the attempt's error.
    await kit.expectHeldNoTransfer(second.orderId);
    expect(await kit.holdNote(second.orderId)).toBe(TON_SIGN_HOLD_NOTE);
    // The attempt got its SENDING row, the insert hit the unique index, nothing was broadcast.
    expect((await attemptsOf(t.db, second.orderId)).map((a) => [a.status, a.error])).toEqual([
      ['FAILED', 'DUPLICATE_PAYLOAD'],
    ]);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
    expect(t.executedOnChain()).toBe(1);
  });

  it("the same order's next attempt after EXPIRED signs the same payload again", async () => {
    pinChain(t.gateway, SIGN_AT_SEC);
    const worker = await kit.bootOneLink();
    const fixture = await t.order();
    worker.tonHooks.afterStoredFn = () => Promise.reject(new Error('the worker died here'));
    await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).rejects.toThrow(
      'the worker died here',
    );
    await t.kill(worker);
    // The chain proves the signed message can never land: EXPIRED, then a new attempt.
    pinChain(t.gateway, PAST_VALID_SEC);
    const next = await kit.bootOneLink();
    await expect(next.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, fixture.orderId)).status).toBe('DELIVERED');
    const transfers = await transfersOf(t.db, fixture.orderId);
    expect(transfers.map((x) => x.status).sort()).toEqual(['CONFIRMED', 'EXPIRED']);
    expect(new Set(transfers.map((x) => x.payloadHash)).size).toBe(1);
  });
});
