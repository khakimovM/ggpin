import { Logger } from '@nestjs/common';
import type { SendResult } from '../../adapters/fulfillment-adapter';
import { SupplierNotAskedError, type SupplierConfirmResult } from '../../adapters/supplier-orders';
import { SEND_WITHIN_MS, TOO_OLD_NOTE } from '../fulfill-supplier-order.runner';
import { ORDER, REF, delivered, found, sent, setup } from './supplier-order-fakes';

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
    // The pause is for new orders. This one is looked for at once: game orders have their own lane.
    expect(t.lookup).toHaveBeenCalledTimes(1);
    expect(t.send).toHaveBeenCalledTimes(1);
  });

  it('found in the list and followed: the pause stays (Y-3: only a clear send ends it)', async () => {
    const t = setup({
      send: () => Promise.resolve({ status: 'UNKNOWN', detail: 'TIMEOUT' }),
      lookup: () => found('ORD-9'),
      confirm: delivered,
      timing: PAUSED,
    });
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.deliver).toHaveBeenCalledTimes(1);
    expect(t.pause.remainingMs('SUP')).toBeGreaterThan(29_000);
  });

  it('a refusal is a clear answer: it ends the pause, the order waits for a person', async () => {
    const proof = { kind: 'MANUAL', evidence: 'refused', reason: 'refused' } as const;
    const t = setup({
      send: () => Promise.resolve({ status: 'NOT_SENT', proof, detail: 'REFUSED' }),
      timing: PAUSED,
    });
    t.pause.sendUnclear('SUP');
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.pause.remainingMs('SUP')).toBe(0);
    expect(t.refund).not.toHaveBeenCalled();
    expect(t.review).toHaveBeenCalledWith(ORDER, 'att-1', 'ADAPTER_ERROR', {
      supplier: { send: 'NOT_SENT', detail: 'REFUSED' },
    });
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

  it('an answer that is not understood does not end the pause (Y-9)', async () => {
    const t = setup({ confirm: () => Promise.resolve({ status: 'UNKNOWN' }), timing: PAUSED });
    for (const id of ['a', 'b']) t.pause.readFailed('SUP', id);
    await expect(t.resume(NAMED)).resolves.toBe('DONE');
    // Still two in a row: the next order without an answer is the third.
    t.pause.readFailed('SUP', 'c');
    expect(t.pause.readRemainingMs('SUP')).toBeGreaterThan(0);

    const late = setup({
      ageMs: DEADLINE,
      confirm: () => Promise.resolve({ status: 'UNKNOWN' }),
      timing: PAUSED,
    });
    for (const id of ['a', 'b', 'c']) late.pause.readFailed('SUP', id);
    await late.resume(NAMED);
    expect(late.confirm).toHaveBeenCalledTimes(1);
    expect(late.pause.readRemainingMs('SUP')).toBeGreaterThan(0);
  });

  it('at the deadline it is asked once more, paused or not', async () => {
    const t = setup({ ageMs: DEADLINE, confirm: delivered, timing: PAUSED });
    for (const id of ['a', 'b', 'c']) t.pause.readFailed('SUP', id);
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

describe('an attempt that was not sent right after its commit (audit L-5, D-3)', () => {
  it('a moment before the limit it is still sent', async () => {
    const t = setup({ ageMs: SEND_WITHIN_MS - 1 });
    await t.fresh();
    expect(t.send).toHaveBeenCalledTimes(1);
  });

  it('too old: never sent, marked so, and no order of the list is taken for it', async () => {
    const t = setup({ ageMs: SEND_WITHIN_MS, lookup: () => found('ORD-9') });
    await expect(t.fresh()).resolves.toBe('DONE');
    expect(t.send).not.toHaveBeenCalled();
    expect(t.lookup).not.toHaveBeenCalled();
    expect(t.bind).not.toHaveBeenCalled();
    const facts = { supplier: { send: 'TOO_OLD' } };
    expect(t.review.mock.calls).toEqual([[ORDER, 'att-1', 'ADAPTER_ERROR', facts, TOO_OLD_NOTE]]);
  });
});

describe('the health the router remembers', () => {
  const proof = { kind: 'MANUAL', evidence: 'refused', reason: 'refused' } as const;
  it.each<[string, SendResult | Error, number]>([
    ['an order', { status: 'SENT', externalRef: REF, supplierOrderId: 'ORD-1' }, 0],
    ['a refusal', { status: 'NOT_SENT', proof }, 1],
    ['no clear answer', { status: 'UNKNOWN' }, 1],
    ['a throw', new Error('cut off'), 1],
  ])('%s: forgotten only when nothing was bought', async (_name, answer, times) => {
    const t = setup({
      send: () => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer)),
    });
    await t.fresh();
    expect(t.forgetHealth.mock.calls).toEqual(Array.from({ length: times }, () => ['SUP']));
  });
});

it('our own budget was empty (n-1): no outage, no back-off, the order just waits', async () => {
  const notAsked = () => Promise.reject(new SupplierNotAskedError());
  const t = setup({ confirm: notAsked, lookup: notAsked, timing: { supplierReadPauseMs: 60_000 } });
  for (const id of ['a', 'b', 'c', 'd']) {
    await expect(t.resume({ supplierOrderId: 'ORD-1', status: 'SENT' }, id)).resolves.toEqual({
      waitMs: 15_000,
    });
    await expect(t.resume({}, id)).resolves.toEqual({ waitMs: 15_000 });
  }
  expect(t.pause.remainingMs('SUP')).toBe(0);
  expect([t.confirm, t.lookup].map((call) => call.mock.calls.length)).toEqual([4, 4]);
});

it('the lookup gets our other orders with a known id', async () => {
  const known = [
    { supplierOrderId: 'ORD-0', supplierSku: 'pubg/60', fields: {}, sentAt: new Date(0) },
  ];
  const t = setup({ known, lookup: () => found() });
  await t.resume();
  expect(t.lookup.mock.calls[0]?.[0]).toMatchObject({ known });
});
