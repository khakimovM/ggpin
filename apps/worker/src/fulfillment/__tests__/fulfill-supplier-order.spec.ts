import {
  DeliveryNotProvenError,
  LivePayoutError,
  PurchaseEntryMissingError,
  ReviewProofError,
  StaleOrderStateError,
} from '@repo/db';
import { Logger } from '@nestjs/common';
import type { SendResult } from '../../adapters/fulfillment-adapter';
import type { SupplierConfirmResult } from '../../adapters/supplier-orders';
import {
  ORDER,
  REF,
  delivered,
  failed,
  found,
  pending,
  sent,
  setup,
  type Script,
} from './supplier-order-fakes';
import { SupplierRefundCapError } from '../supplier-refund-cap';

// D-108: an order at a supplier without an idempotency key. One POST in the life of the order; a
// lost answer is looked up, never sent again; only the supplier's documented final status, about the
// stored id, refunds; everything unclear is NEEDS_REVIEW.

const NAMED = { status: 'SENT', supplierOrderId: 'ORD-1' } as const;
const DEADLINE = 2_700_000;

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => jest.restoreAllMocks());

describe('the run that sends', () => {
  it('one send; the id is stored BEFORE the order is followed by it; delivered once', async () => {
    const t = setup({ confirm: delivered });
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.bind).toHaveBeenCalledWith(ORDER, 'att-1', 'ORD-1', { send: 'SENT' });
    expect(t.bind.mock.invocationCallOrder[0]).toBeLessThan(
      t.confirm.mock.invocationCallOrder[0] ?? 0,
    );
    expect(t.confirm.mock.calls[0]?.[2]).toMatchObject({ supplierOrderId: 'ORD-1' });
    expect(t.deliver).toHaveBeenCalledTimes(1);
    expect(t.review).not.toHaveBeenCalled();
    expect(t.lookup).not.toHaveBeenCalled();
  });

  const lost: [string, () => Promise<SendResult>][] = [
    ['UNKNOWN', () => Promise.resolve({ status: 'UNKNOWN' })],
    ['a throw (5xx, a dropped connection)', () => Promise.reject(new Error('HTTP 502'))],
    ['no answer before the timeout', () => new Promise(() => undefined)],
    ['SENT without an id', () => sent()],
    ['SENT with an id that is not one', () => sent('bad id')],
  ];
  it.each(lost)('%s: looked up, never sent again', async (_name, send) => {
    const t = setup({ send, lookup: () => found('ORD-9'), timing: { supplierInlineWaitMs: 0 } });
    await expect(t.fresh()).resolves.toEqual({ waitMs: 15_000 });
    expect(t.send).toHaveBeenCalledTimes(1);
    expect(t.bind).toHaveBeenCalledWith(ORDER, 'att-1', 'ORD-9', { send: 'FOUND_IN_LIST' });
  });

  it.each<[string, SendResult]>([
    [
      'a claimed refusal',
      { status: 'NOT_SENT', proof: { kind: 'MANUAL', evidence: 'refused', reason: 'refused' } },
    ],
    ['another reference', { status: 'SENT', externalRef: 'other', supplierOrderId: 'ORD-1' }],
  ])('%s: NEEDS_REVIEW, nothing stored, no next attempt', async (_name, answer) => {
    const t = setup({ send: () => Promise.resolve(answer) });
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.review).toHaveBeenCalledWith(ORDER, 'att-1', 'ADAPTER_ERROR', expect.anything());
    expect(t.bind).not.toHaveBeenCalled();
    expect(t.refund).not.toHaveBeenCalled();
  });

  it('the id could not be stored: the error goes up (the job is retried), the log keeps the id', async () => {
    const error = jest.spyOn(Logger.prototype, 'error');
    const t = setup({ bind: () => Promise.reject(new Error('db down')) });
    await expect(t.fresh()).rejects.toThrow('db down');
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ORD-1'));
    expect(t.review).not.toHaveBeenCalled();
  });

  it('the id belongs to another order: NEEDS_REVIEW, its status is never read', async () => {
    const t = setup({ bind: () => Promise.resolve('TAKEN') });
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.review).toHaveBeenCalledTimes(1);
    expect(t.confirm).not.toHaveBeenCalled();
  });

  it('the order was decided elsewhere meanwhile: nothing more is done', async () => {
    const t = setup({ bind: () => Promise.resolve('CLOSED') });
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.confirm).not.toHaveBeenCalled();
    expect(t.review).not.toHaveBeenCalled();
  });

  it('waits a little for a quick supplier before it gives the queue back', async () => {
    const answers = [pending, pending];
    const t = setup({
      confirm: (id, order) => (answers.shift() ?? delivered)(id, order),
      timing: { supplierInlineWaitMs: 5_000 },
    });
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.confirm).toHaveBeenCalledTimes(3);
  });
});

describe('a resumed run (a retry, a delayed job, a restarted worker) never sends', () => {
  it.each(['SENDING', 'SENT', 'UNKNOWN'] as const)(
    '%s without an id: the list is asked, no POST',
    async (status) => {
      const t = setup({ lookup: () => found('ORD-9'), confirm: delivered });
      await expect(t.resume({ status })).resolves.toBe('DONE');
      expect(t.send).not.toHaveBeenCalled();
      expect(t.deliver).toHaveBeenCalledTimes(1);
    },
  );

  it('even when it is handed something to send: an attempt that has left SENDING is not sent', async () => {
    const t = setup();
    const { adapter, runner } = t;
    const { attempt, context, prepared } =
      jest.requireActual<typeof import('./supplier-order-fakes')>('./supplier-order-fakes');
    await runner.run(context, attempt({ status: 'SENT' }), adapter, prepared);
    await runner.run(context, attempt(NAMED), adapter, prepared);
    expect(t.send).not.toHaveBeenCalled();
  });

  it('with an id: one question, then the queue is given back', async () => {
    const t = setup({ timing: { supplierInlineWaitMs: 60_000 } });
    await expect(t.resume(NAMED)).resolves.toEqual({ waitMs: 15_000 });
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.lookup).not.toHaveBeenCalled();
  });

  it.each([
    [119_999, 15_000],
    [120_000, 30_000],
    [600_000, 60_000],
    [DEADLINE - 5_000, 5_000],
  ])('aged %i ms it looks again in %i ms, never past the deadline', async (ageMs, waitMs) => {
    await expect(setup({ ageMs }).resume(NAMED)).resolves.toEqual({ waitMs });
  });

  it('at the deadline: asked once more, then NEEDS_REVIEW (CONFIRM_TIMEOUT), never a refund', async () => {
    const t = setup({ ageMs: DEADLINE });
    await expect(t.resume(NAMED)).resolves.toBe('DONE');
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.review).toHaveBeenCalledWith(ORDER, 'att-1', 'CONFIRM_TIMEOUT', expect.anything());
    expect(t.refund).not.toHaveBeenCalled();
    const late = setup({ ageMs: DEADLINE, confirm: delivered });
    await late.resume(NAMED);
    expect(late.deliver).toHaveBeenCalledTimes(1);
  });

  it('a status that cannot be read is waited for, and the order is left alone a while', async () => {
    const t = setup({
      confirm: () => Promise.reject(new Error('HTTP 503')),
      timing: { supplierReadPauseMs: 60_000 },
    });
    for (let run = 0; run < 2; run += 1) {
      const step = await t.resume(NAMED);
      expect(step).toEqual({ waitMs: expect.any(Number) as number });
      // Not before its own back-off ends: a job that wakes earlier would only wait again.
      expect((step as { waitMs: number }).waitMs).toBeGreaterThan(50_000);
    }
    expect(t.confirm).toHaveBeenCalledTimes(1);
    expect(t.review).not.toHaveBeenCalled();
  });

  it.each<SupplierConfirmResult>([{ status: 'UNKNOWN' }, { status: 'PROVIDER_FAILED' }])(
    'the undocumented status $status: NEEDS_REVIEW, no refund',
    async (answer) => {
      const t = setup({ confirm: () => Promise.resolve(answer) });
      await expect(t.resume(NAMED)).resolves.toBe('DONE');
      expect(t.review).toHaveBeenCalledWith(ORDER, 'att-1', 'ADAPTER_ERROR', expect.anything());
      expect(t.refund).not.toHaveBeenCalled();
    },
  );
});

describe('the lookup: exactly one order that can only be ours', () => {
  const OLD = 120_000;
  const cases: [string, Script, 'wait' | 'review' | 'bind'][] = [
    ['one', { lookup: () => found('A') }, 'bind'],
    ['the same one twice', { lookup: () => found('A', 'A') }, 'bind'],
    ['two, one of another attempt', { lookup: () => found('A', 'B'), taken: ['A'] }, 'bind'],
    ['one, of another attempt', { lookup: () => found('A'), taken: ['A'], ageMs: OLD }, 'review'],
    [
      'one, but another attempt waits for the same',
      { lookup: () => found('A'), rival: true },
      'review',
    ],
    ['two', { lookup: () => found('A', 'B') }, 'review'],
    ['an id that is not one', { lookup: () => found('A B') }, 'review'],
    ['none yet', { lookup: () => found(), ageMs: OLD - 1 }, 'wait'],
    ['none', { lookup: () => found(), ageMs: OLD }, 'review'],
    [
      'the list cannot be read',
      { lookup: () => Promise.resolve({ status: 'UNAVAILABLE' }) },
      'wait',
    ],
    ['the list throws', { lookup: () => Promise.reject(new Error('x')), ageMs: OLD }, 'wait'],
    ['never readable', { lookup: () => Promise.reject(new Error('x')), ageMs: DEADLINE }, 'review'],
    ['no lookup in the adapter', { lookup: null }, 'review'],
  ];
  it.each(cases)('%s -> %s', async (_name, script, outcome) => {
    const t = setup(script);
    const step = await t.resume();
    expect(t.send).not.toHaveBeenCalled();
    expect(t.refund).not.toHaveBeenCalled(); // "not in the list" is never "not sent"
    expect(t.bind).toHaveBeenCalledTimes(outcome === 'bind' ? 1 : 0);
    expect(t.review).toHaveBeenCalledTimes(outcome === 'review' ? 1 : 0);
    if (outcome === 'review') expect(step).toBe('DONE');
    else expect(step).toHaveProperty('waitMs');
  });
});

describe('the supplier says it did not deliver', () => {
  it('refunds with a proof about the STORED id, then the effects, once', async () => {
    const t = setup({ confirm: failed });
    await expect(t.resume(NAMED)).resolves.toBe('DONE');
    expect(t.refund).toHaveBeenCalledTimes(1);
    expect(t.refund.mock.calls[0]?.[1]).toMatchObject({
      kind: 'SUPPLIER_STATUS',
      adapter: 'SUP',
      supplierOrderId: 'ORD-1',
      status: 'FAILED',
      observedAt: '2026-12-15T10:00:00.000Z',
    });
    expect(t.refund.mock.calls[0]?.[2]).toEqual({ send: 'SENT', confirm: 'NOT_DELIVERED' });
    expect(t.afterRefund).toHaveBeenCalledWith(ORDER, 'cm9user');
    // The owner hears of every refund made on the supplier's word alone (audit M-1).
    const notice = { kind: 'ALERT', alert: 'supplierOrderRefunded', refId: ORDER };
    expect(t.notify.mock.calls).toEqual([[[notice]]]);
    expect(t.review).not.toHaveBeenCalled();
  });

  it.each([
    ['the proof does not bind', new ReviewProofError('MISMATCH', ORDER), null],
    ['another payout may be out', new LivePayoutError(ORDER, 'att-0'), null],
    ['the helper refuses the exit', new DeliveryNotProvenError(ORDER, 'no proof'), null],
    ['a database guard refuses', Object.assign(new Error('GG001'), { code: 'GG001' }), null],
    ['no purchase to give back', new PurchaseEntryMissingError(ORDER), 'orderNoPurchase'],
    ['the daily cap is used up', new SupplierRefundCapError('SUP'), 'supplierRefundLimit'],
  ])('%s: NEEDS_REVIEW, no effects', async (_name, error, alert) => {
    const t = setup({
      confirm: failed,
      refund: () => Promise.reject(error),
    });
    await expect(t.resume(NAMED)).resolves.toBe('DONE');
    expect(t.review).toHaveBeenCalledWith(ORDER, 'att-1', 'ADAPTER_ERROR', expect.anything());
    expect(t.afterRefund).not.toHaveBeenCalled();
    expect(t.notify.mock.calls).toEqual(
      alert === null ? [] : [[[{ kind: 'ALERT', alert, refId: ORDER }]]],
    );
  });

  it('someone decided first: nothing; a database error: thrown, the next run asks again', async () => {
    const stale = setup({
      confirm: failed,
      refund: () => Promise.reject(new StaleOrderStateError(ORDER, 'PROCESSING')),
    });
    await expect(stale.resume(NAMED)).resolves.toBe('DONE');
    expect(stale.review).not.toHaveBeenCalled();
    const down = setup({
      confirm: failed,
      refund: () => Promise.reject(new Error('db down')),
    });
    await expect(down.resume(NAMED)).rejects.toThrow('db down');
    expect(down.review).not.toHaveBeenCalled();
  });
});

it('an attempt without our own reference is not understood: NEEDS_REVIEW', async () => {
  const t = setup();
  await expect(t.resume({ externalRef: null })).resolves.toBe('DONE');
  expect(t.review).toHaveBeenCalledTimes(1);
  expect(REF).toContain(ORDER);
});
