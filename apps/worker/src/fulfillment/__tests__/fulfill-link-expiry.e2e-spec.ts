import { FragmentUnavailableError } from '../../adapters/fragment/fragment-api-client';
import type {
  AttemptJson,
  PrepareContext,
  PrepareResult,
} from '../../adapters/fulfillment-adapter';
import { SimulatedFragmentAdapter } from '../../adapters/simulator/simulated-fragment.adapter';
import { pinChain } from '../../ton/__tests__/ton-e2e.harness';
import { RetryLaterError, tonInstructionOf } from '../fulfill-steps';
import { attemptsOf, orderRow, transfersOf } from './fulfill-e2e.fixtures';
import { useFulfillE2e } from './fulfill-e2e.harness';

// S8 round 2 in the fulfillment core:
// - CR #1 / SA H-1: a link that expired before signing (a worker that died after SENDING, a long
//   backoff) is never signed; the attempt is FAILED with TON_NOT_SENT_LINK_EXPIRED, which does NOT
//   count against MAX_SEND_ATTEMPTS, the job retries with a fresh prepare; the last try holds
//   NO_ADAPTER. A Fragment instruction without a deadline is held before SENDING.
// - CR #10 / SA L-4 (owner 2026-11-30): a transient prepare failure (AdapterTransientError) on
//   the last try is HELD NO_ADAPTER (the reconciler releases it), anything else ADAPTER_ERROR;
//   a refusal carries its fixed code into the hold note (CR #14).

const t = useFulfillE2e();
const nowSec = (): number => Math.floor(Date.now() / 1_000);
/** Valid when prepared at chain = now: 60 s valid_until + 30 s reserve + 10 s to spare. */
const SHORT_LINK = (): number => nowSec() + 100;

afterEach(() => jest.restoreAllMocks());

/** The simulator with a deadline of the test's choosing (undefined: none at all). */
class LinkFragment extends SimulatedFragmentAdapter {
  link: () => number | undefined = () => nowSec() + 600;
  failure: Error | null = null;
  refusal: PrepareResult | null = null;

  override async prepare(context: PrepareContext): Promise<PrepareResult> {
    if (this.failure !== null) throw this.failure;
    if (this.refusal !== null) return this.refusal;
    const result = await super.prepare(context);
    if (result.status !== 'READY') return result;
    const request = result.prepared.request;
    const ton = tonInstructionOf(request);
    if (ton === null || typeof request !== 'object' || request === null || Array.isArray(request)) {
      throw new Error('the simulator gave no TON instruction');
    }
    const rest = {
      toAddress: ton.toAddress,
      amountNano: ton.amountNano,
      payloadBoc: ton.payloadBoc,
    };
    const link = this.link();
    const nextTon: AttemptJson = link === undefined ? rest : { ...rest, linkValidUntilSec: link };
    return { ...result, prepared: { ...result.prepared, request: { ...request, ton: nextTon } } };
  }
}

async function bootWith() {
  const fragment = new LinkFragment(t.env, t.script);
  const worker = await t.boot({ adapters: new Map([['FRAGMENT', fragment]]) });
  return { fragment, worker };
}

async function holdNote(orderId: string): Promise<string | null> {
  const event = await t.db.orderEvent.findFirst({
    where: { orderId, to: 'HELD' },
    select: { note: true },
  });
  return event?.note ?? null;
}

describe('fulfill-order: the payment link deadline (S8 round 2, CR #1 / SA H-1)', () => {
  it('a worker that died after SENDING resumes a dead link: FAILED (not counted), fresh prepares', async () => {
    pinChain(t.gateway, 0);
    const { fragment, worker } = await bootWith();
    fragment.link = SHORT_LINK;
    const fixture = await t.order();
    worker.hooks.afterSendingFn = () => Promise.reject(new Error('the worker died here'));
    await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).rejects.toThrow(
      'the worker died here',
    );
    await t.kill(worker);
    const next = await t.boot({ adapters: new Map([['FRAGMENT', fragment]]) });
    // The stall: the chain moved on 20 s; the stored link cannot be met any more.
    pinChain(t.gateway, 20);
    for (let round = 0; round < 2; round += 1) {
      await expect(next.service.run(fixture.orderId, { finalAttempt: false })).rejects.toThrow(
        RetryLaterError,
      );
    }
    expect((await attemptsOf(t.db, fixture.orderId)).map((a) => [a.status, a.error])).toEqual([
      ['FAILED', 'TON_NOT_SENT_LINK_EXPIRED'],
      ['FAILED', 'TON_NOT_SENT_LINK_EXPIRED'],
    ]);
    expect(await transfersOf(t.db, fixture.orderId)).toHaveLength(0);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
    expect((await orderRow(t.db, fixture.orderId)).status).toBe('PROCESSING');

    // A fresh link: a third attempt pays (two expired links did not use up MAX_SEND_ATTEMPTS = 2).
    fragment.link = () => nowSec() + 600;
    await expect(next.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe('DONE');
    expect((await orderRow(t.db, fixture.orderId)).status).toBe('DELIVERED');
    expect((await attemptsOf(t.db, fixture.orderId)).map((a) => a.status)).toEqual([
      'FAILED',
      'FAILED',
      'CONFIRMED',
    ]);
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });

  it('a dead link on the last try: HELD NO_ADAPTER, nothing signed', async () => {
    pinChain(t.gateway, 20);
    const { fragment, worker } = await bootWith();
    fragment.link = SHORT_LINK;
    const fixture = await t.order();
    await expect(worker.service.run(fixture.orderId, { finalAttempt: true })).resolves.toBe('DONE');
    expect(await orderRow(t.db, fixture.orderId)).toEqual(
      expect.objectContaining({ status: 'HELD', statusReason: 'NO_ADAPTER' }),
    );
    expect((await attemptsOf(t.db, fixture.orderId)).map((a) => [a.status, a.error])).toEqual([
      ['FAILED', 'TON_NOT_SENT_LINK_EXPIRED'],
    ]);
    expect(await transfersOf(t.db, fixture.orderId)).toHaveLength(0);
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it('a Fragment instruction without the deadline is held before SENDING', async () => {
    const { fragment, worker } = await bootWith();
    fragment.link = () => undefined;
    const fixture = await t.order();
    await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
      'DONE',
    );
    expect(await orderRow(t.db, fixture.orderId)).toEqual(
      expect.objectContaining({ status: 'HELD', statusReason: 'ADAPTER_ERROR' }),
    );
    expect(await attemptsOf(t.db, fixture.orderId)).toHaveLength(0);
  });
});

describe('fulfill-order: transient prepare failures (S8 round 2, CR #10 / SA L-4)', () => {
  it('transient through the last try: HELD NO_ADAPTER (released when a route is healthy)', async () => {
    const { fragment, worker } = await bootWith();
    fragment.failure = new FragmentUnavailableError('BUSY');
    const fixture = await t.order();
    await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).rejects.toThrow(
      FragmentUnavailableError,
    );
    await expect(worker.service.run(fixture.orderId, { finalAttempt: true })).resolves.toBe('DONE');
    expect(await orderRow(t.db, fixture.orderId)).toEqual(
      expect.objectContaining({ status: 'HELD', statusReason: 'NO_ADAPTER' }),
    );
    expect(await attemptsOf(t.db, fixture.orderId)).toHaveLength(0);
  });

  it('any other prepare error through the last try stays ADAPTER_ERROR (by class, not text)', async () => {
    const { fragment, worker } = await bootWith();
    // The same words as a transient one: only the class decides.
    fragment.failure = new Error('BUSY');
    const fixture = await t.order();
    await expect(worker.service.run(fixture.orderId, { finalAttempt: true })).resolves.toBe('DONE');
    expect(await orderRow(t.db, fixture.orderId)).toEqual(
      expect.objectContaining({ status: 'HELD', statusReason: 'ADAPTER_ERROR' }),
    );
  });

  it('a refusal holds ADAPTER_ERROR with its fixed code in the note (CR #14)', async () => {
    const { fragment, worker } = await bootWith();
    fragment.refusal = { status: 'REFUSED', reason: 'kyc first', code: 'KYC' };
    const fixture = await t.order();
    await expect(worker.service.run(fixture.orderId, { finalAttempt: false })).resolves.toBe(
      'DONE',
    );
    expect(await orderRow(t.db, fixture.orderId)).toEqual(
      expect.objectContaining({ status: 'HELD', statusReason: 'ADAPTER_ERROR' }),
    );
    expect(await holdNote(fixture.orderId)).toContain('PROVIDER_REFUSED_KYC');
  });
});
