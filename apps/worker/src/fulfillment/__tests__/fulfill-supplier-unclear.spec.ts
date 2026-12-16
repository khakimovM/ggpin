import { Logger } from '@nestjs/common';
import type { SendResult } from '../../adapters/fulfillment-adapter';
import type { SupplierConfirmResult } from '../../adapters/supplier-orders';
import { ORDER, delivered, found, sent, setup } from './supplier-order-fakes';

// D-108, the supplier that cannot be understood: an answer about another order, an unclear `send`,
// reads that fail. Never a guess, never a second POST, and one bad order does not stop the others.

const NAMED = { status: 'SENT', supplierOrderId: 'ORD-1' } as const;
const DEADLINE = 2_700_000;

beforeEach(() => {
  for (const level of ['log', 'warn', 'error'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation(() => undefined);
  }
});
afterEach(() => jest.restoreAllMocks());
describe('an answer about another order (L-4)', () => {
  it.each<[string, SupplierConfirmResult]>([
    ['delivered', { status: 'DELIVERED', supplierOrderId: 'ORD-2' }],
    ['failed', { status: 'NOT_DELIVERED', supplierStatus: 'FAILED', supplierOrderId: 'ORD-2' }],
    ['pending', { status: 'PENDING', supplierOrderId: 'ORD-2' }],
    // An adapter that forgot the id: the type forbids it, the core does not rely on that.
    ['delivered without an id', { status: 'DELIVERED' } as unknown as SupplierConfirmResult],
  ])('%s: NEEDS_REVIEW, neither delivered nor refunded', async (_name, answer) => {
    const t = setup({ confirm: () => Promise.resolve(answer) });
    await expect(t.resume(NAMED)).resolves.toBe('DONE');
    expect(t.deliver).not.toHaveBeenCalled();
    expect(t.refund).not.toHaveBeenCalled();
    expect(t.review).toHaveBeenCalledWith(ORDER, 'att-1', 'ADAPTER_ERROR', {
      supplier: { confirm: 'UNKNOWN', detail: 'SUPPLIER_ORDER_MISMATCH' },
    });
  });
});

describe('an unclear send', () => {
  const PAUSED = { supplierReadPauseMs: 30_000 };

  it.each<[string, () => Promise<SendResult>, string, RegExp]>([
    [
      'UNKNOWN',
      () =>
        Promise.resolve({ status: 'UNKNOWN', detail: 'HTTP 500\nAuthorization: Bearer abc.def' }),
      'UNKNOWN',
      /^HTTP 500 /,
    ],
    ['a throw', () => Promise.reject(new Error('socket hang up')), 'THREW', /socket hang up/],
  ])('%s: kept without secrets, the supplier is paused', async (_name, send, kind, text) => {
    const t = setup({ send, timing: PAUSED });
    await expect(t.fresh()).resolves.toEqual({ waitMs: 15_000 });
    const note = t.noteSendAnswer.mock.calls[0]?.[2];
    expect(note?.kind).toBe(kind);
    expect(note?.detail).toMatch(text);
    expect(note?.detail).not.toContain('abc.def');
    expect(note?.detail).not.toContain('\n');
    expect(t.pause.remainingMs('SUP')).toBeGreaterThan(29_000);
    // The queue is not held a second time: the list is read after the pause.
    expect(t.lookup).not.toHaveBeenCalled();
    expect(t.send).toHaveBeenCalledTimes(1);
  });

  it('an id that is not one: kept; the supplier did answer, so nothing is paused', async () => {
    const t = setup({ send: () => sent('bad id'), lookup: () => found('ORD-9'), timing: PAUSED });
    await t.fresh();
    expect(t.noteSendAnswer.mock.calls[0]?.[2]).toEqual({ kind: 'BAD_ORDER_ID', detail: 'bad id' });
    expect(t.pause.remainingMs('SUP')).toBe(0);
    expect(t.bind).toHaveBeenCalledTimes(1);
  });

  it('a note that cannot be stored changes nothing', async () => {
    const t = setup({
      send: () => Promise.resolve({ status: 'UNKNOWN' }),
      noteSendAnswer: () => Promise.reject(new Error('db down')),
    });
    await expect(t.fresh()).resolves.toEqual({ waitMs: 15_000 });
    expect(t.review).not.toHaveBeenCalled();
  });

  it('a clear send ends the pause', async () => {
    const t = setup({ timing: PAUSED });
    t.pause.sendUnclear('SUP');
    await t.fresh();
    expect(t.pause.remainingMs('SUP')).toBe(0);
  });
});

describe('reads that fail', () => {
  const PAUSED = { supplierReadPauseMs: 30_000 };

  it('one order that always fails: the others are still asked and delivered', async () => {
    const t = setup({
      confirm: (id, order) =>
        order === 'BAD' ? Promise.reject(new Error('HTTP 500')) : delivered(id, order),
      timing: PAUSED,
    });
    for (let round = 0; round < 5; round += 1) {
      await expect(t.resume(NAMED, 'BAD')).resolves.toHaveProperty('waitMs');
      await expect(t.resume(NAMED, `GOOD-${String(round)}`)).resolves.toBe('DONE');
    }
    expect(t.deliver).toHaveBeenCalledTimes(5);
    // The bad one has its own back-off: it took the queue's time once, not five times.
    expect(t.confirm).toHaveBeenCalledTimes(6);
  });

  it('an outage: after three orders the supplier is not asked any more', async () => {
    const t = setup({ confirm: () => Promise.reject(new Error('HTTP 503')), timing: PAUSED });
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      await expect(t.resume(NAMED, id)).resolves.toHaveProperty('waitMs');
    }
    expect(t.confirm).toHaveBeenCalledTimes(3);
    expect(t.pause.remainingMs('SUP')).toBeGreaterThan(0);
  });

  it('at the deadline it is asked once more, paused or not', async () => {
    const t = setup({ ageMs: DEADLINE, confirm: delivered, timing: PAUSED });
    t.pause.sendUnclear('SUP');
    await expect(t.resume(NAMED)).resolves.toBe('DONE');
    expect(t.deliver).toHaveBeenCalledTimes(1);
  });

  it('an unreadable list counts as a failed read', async () => {
    const t = setup({
      lookup: () => Promise.resolve({ status: 'UNAVAILABLE' }),
      timing: PAUSED,
    });
    for (const id of ['a', 'b', 'c']) await t.resume({}, id);
    expect(t.pause.remainingMs('SUP')).toBeGreaterThan(0);
  });
});
