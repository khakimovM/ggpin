import { FRAGMENT_RECORDED_PAYEES_RAW } from '../../adapters/fragment/fragment-payees';
import { SIMULATED_FRAGMENT_PAY_ADDRESS } from '../../adapters/simulator/simulator-script';
import { SimulatedFragmentAdapter } from '../../adapters/simulator/simulated-fragment.adapter';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { PayloadRefMismatchError } from '../../ton/ton-order-sign-checks';
import { TON_SIGN_HOLD_NOTE } from '../../ton/ton-sign-guards';
import { attemptsOf, orderRow, transfersOf } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { useDuplicateKit } from './fulfill-duplicate.e2e-kit';

// Stage 2 fix (CR #3 / SA L-1, CR #9a), comment binding of the owner (2026-12-08), in the real flow.
// - A payload whose comment does not name the attempt's product, count and Ref (or is not the
//   checked payload): the signing transaction throws
//   PayloadRefMismatchError (rollback), so no TonTransfer exists and nothing is broadcast; the
//   job's last try ends in NEEDS_REVIEW (never a refund, never a second payment).
// - A FRAGMENT attempt without a request id is never handed to the TON module: review.
// - D-89 SA L-3 (review CR): with both recorded Fragment payees in FRAGMENT_PAY_ADDRESSES, a Stars
//   payout to the PREMIUM payee passes the allowlist everywhere but is held by the signing
//   transaction (PAY_ADDRESS_NOT_ALLOWED): no TonTransfer, nothing broadcast.

const t = useFulfillE2e();
const kit = useDuplicateKit(t);
/** FRAGMENT_PAY_ADDRESSES of the payee tests: the simulator's payee and both recorded payees. */
const allowed = new Set([
  SIMULATED_FRAGMENT_PAY_ADDRESS,
  FRAGMENT_RECORDED_PAYEES_RAW.STARS,
  FRAGMENT_RECORDED_PAYEES_RAW.PREMIUM,
]);

describe('fulfill-order: the Ref binding under the signing locks', () => {
  it('payload names another Ref: no transfer, not sent; the last try is NEEDS_REVIEW', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootRefMismatch();
    const order = await t.order();
    await expect(worker.service.run(order.orderId, { finalAttempt: false })).rejects.toBeInstanceOf(
      PayloadRefMismatchError,
    );
    expect(await transfersOf(t.db, order.orderId)).toHaveLength(0);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
    await expect(worker.service.run(order.orderId, { finalAttempt: true })).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('NEEDS_REVIEW');
    expect(await transfersOf(t.db, order.orderId)).toHaveLength(0);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it('a Stars payout to the Stars recorded payee: signed, sent once, DELIVERED (D-89 SA L-3)', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootPayee(FRAGMENT_RECORDED_PAYEES_RAW.STARS, allowed);
    const order = await t.order();
    await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('DELIVERED');
    const transfers = await transfersOf(t.db, order.orderId);
    expect(transfers).toHaveLength(1);
    expect(transfers[0]?.toAddress).toBe(FRAGMENT_RECORDED_PAYEES_RAW.STARS);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('a Stars payout to the Premium recorded payee: HELD at signing, no transfer (D-89 SA L-3)', async () => {
    pinChain(t.gateway, 0);
    const worker = await kit.bootPayee(FRAGMENT_RECORDED_PAYEES_RAW.PREMIUM, allowed);
    const order = await t.order();
    await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    await kit.expectHeldNoTransfer(order.orderId);
    expect(await kit.holdNote(order.orderId)).toBe(TON_SIGN_HOLD_NOTE);
    expect((await attemptsOf(t.db, order.orderId)).map((a) => [a.status, a.error])).toEqual([
      ['FAILED', 'PAY_ADDRESS_NOT_ALLOWED'],
    ]);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it('a FRAGMENT attempt without a request id is reviewed, never signed', async () => {
    pinChain(t.gateway, 0);
    class NoReqId extends SimulatedFragmentAdapter {
      override async prepare(...args: Parameters<SimulatedFragmentAdapter['prepare']>) {
        const result = await super.prepare(...args);
        if (result.status !== 'READY') return result;
        const request = result.prepared.request;
        if (typeof request !== 'object' || request === null || Array.isArray(request)) {
          throw new Error('the simulator gave no request object');
        }
        const { fragment: _fragment, ...rest } = request as Record<string, never>;
        return { ...result, prepared: { ...result.prepared, request: rest } };
      }
    }
    const worker = await t.boot({
      adapters: new Map([['FRAGMENT', new NoReqId(t.env, t.script)]]),
    });
    const order = await t.order();
    await expect(worker.service.run(order.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, order.orderId)).status).toBe('NEEDS_REVIEW');
    expect(await attemptsOf(t.db, order.orderId)).toHaveLength(1);
    expect(await transfersOf(t.db, order.orderId)).toHaveLength(0);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });
});
