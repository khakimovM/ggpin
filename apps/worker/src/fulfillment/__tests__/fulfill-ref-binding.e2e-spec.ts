import { SimulatedFragmentAdapter } from '../../adapters/simulator/simulated-fragment.adapter';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { PayloadRefMismatchError } from '../../ton/ton-order-sign-checks';
import { attemptsOf, orderRow, transfersOf } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';
import { useDuplicateKit } from './fulfill-duplicate.e2e-kit';

// Stage 2 fix (CR #3 / SA L-1, CR #9a), comment binding of the owner (2026-12-08), in the real flow.
// - A payload whose comment does not name the attempt's product, count and Ref (or is not the
//   checked payload): the signing transaction throws
//   PayloadRefMismatchError (rollback), so no TonTransfer exists and nothing is broadcast; the
//   job's last try ends in NEEDS_REVIEW (never a refund, never a second payment).
// - A FRAGMENT attempt without a request id is never handed to the TON module: review.

const t = useFulfillE2e();
const kit = useDuplicateKit(t);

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
