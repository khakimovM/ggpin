import { Logger } from '@nestjs/common';
import { SupplierNotAskedError, type SupplierConfirmResult } from '../../adapters/supplier-orders';
import type { AdapterRouter } from '../adapter-router';
import type { AttemptRow, AttemptsRepository } from '../attempts.repository';
import type { OrderStateRepository } from '../order-state.repository';
import { LATE_STATUS_ASK_FOR_MS, SupplierLateStatus } from '../supplier-late-status';
import type { SupplierOrdersRepository } from '../supplier-orders.repository';
import { SupplierPause } from '../supplier-pause';
import {
  ORDER,
  TIMING,
  attempt,
  delivered,
  pending,
  setup,
  type Script,
} from './supplier-order-fakes';

// D-108 (4): what a supplier says later about an order in NEEDS_REVIEW. Read only, about the one
// stored id, bounded; only a FINAL status gives a proof.

const NAMED = attempt({ status: 'UNKNOWN', supplierOrderId: 'ORD-1' });

beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function late(
  answer: NonNullable<Script['confirm']>,
  over: { attempts?: AttemptRow[]; status?: string; ageMs?: number } = {},
) {
  const { adapter, confirm, send, lookup } = setup({ confirm: answer });
  const order = {
    id: ORDER,
    status: over.status ?? 'NEEDS_REVIEW',
    fields: {},
    supplierCode: null,
  };
  const service = new SupplierLateStatus(
    {
      load: (id: string) => Promise.resolve({ ...order, id }),
    } as unknown as OrderStateRepository,
    {
      list: () => Promise.resolve(over.attempts ?? [NAMED]),
      ageMs: () => Promise.resolve(over.ageMs ?? 3_600_000),
    } as unknown as AttemptsRepository,
    {
      databaseNow: () => Promise.resolve(new Date('2026-12-15T11:00:00.000Z')),
    } as unknown as SupplierOrdersRepository,
    { adapterOf: (code: string) => (code === 'SUP' ? adapter : null) } as unknown as AdapterRouter,
    new SupplierPause({ ...TIMING, supplierReadPauseMs: 30_000 }),
  );
  service.beginTick();
  return { service, confirm, send, lookup };
}

const OWN = { supplierOrderId: 'ORD-1' };
it.each<[SupplierConfirmResult, string | null]>([
  [{ status: 'DELIVERED', ...OWN }, 'COMPLETED'],
  [{ status: 'NOT_DELIVERED', supplierStatus: 'REFUNDED', ...OWN }, 'REFUNDED'],
  [{ status: 'NOT_DELIVERED', supplierStatus: 'FAILED', ...OWN }, 'FAILED'],
  // The supplier answered about another order (L-4): it says nothing about ours.
  [{ status: 'DELIVERED', supplierOrderId: 'ORD-2' }, null],
  [{ status: 'NOT_DELIVERED', supplierStatus: 'FAILED', supplierOrderId: 'ORD-2' }, null],
  [{ status: 'PENDING', ...OWN }, null],
  [{ status: 'UNKNOWN' }, null],
  [{ status: 'PROVIDER_FAILED' }, null],
])('%j -> proof of %s', async (answer, status) => {
  const { service, confirm, send } = late(() => Promise.resolve(answer));
  const proof = await service.proofOf(ORDER);
  if (status === null) expect(proof).toBeNull();
  else
    expect(proof).toMatchObject({
      kind: 'SUPPLIER_STATUS',
      adapter: 'SUP',
      supplierOrderId: 'ORD-1',
      status,
      observedAt: '2026-12-15T11:00:00.000Z',
    });
  expect(confirm.mock.calls[0]?.[2]).toMatchObject({ supplierOrderId: 'ORD-1' });
  expect(send).not.toHaveBeenCalled();
});

it.each([
  ['an attempt without an id', { attempts: [attempt({ status: 'UNKNOWN' })] }],
  ['two open attempts', { attempts: [NAMED, attempt({ id: 'att-2', status: 'SENT' })] }],
  ['no open attempt', { attempts: [{ ...NAMED, status: 'FAILED' as const }] }],
  ['another adapter', { attempts: [{ ...NAMED, adapter: 'FRAGMENT' }] }],
  ['an order no longer in review', { status: 'DELIVERED' }],
  ['an attempt older than a week', { ageMs: LATE_STATUS_ASK_FOR_MS }],
])('%s: nobody is asked, no proof', async (_name, over) => {
  const { service, confirm, lookup } = late(delivered, over);
  await expect(service.proofOf(ORDER)).resolves.toBeNull();
  expect(confirm).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
});

it('one order is asked at most every few minutes', async () => {
  jest.useFakeTimers({ now: 1_000_000_000, doNotFake: ['setTimeout', 'clearTimeout', 'nextTick'] });
  const { service, confirm } = late(pending);
  await service.proofOf(ORDER);
  service.beginTick();
  await service.proofOf(ORDER);
  expect(confirm).toHaveBeenCalledTimes(1);
  jest.setSystemTime(1_000_000_000 + 300_000);
  service.beginTick();
  await service.proofOf(ORDER);
  expect(confirm).toHaveBeenCalledTimes(2);
});

describe('a question without an answer', () => {
  const START = 1_000_000_000;
  const MINUTE = 60_000;
  beforeEach(() =>
    jest.useFakeTimers({ now: START, doNotFake: ['setTimeout', 'clearTimeout', 'nextTick'] }),
  );

  /** The order ids asked about in one tick at `minute`, the list walked in the same order. */
  async function tick(t: ReturnType<typeof late>, minute: number, orders: readonly string[]) {
    jest.setSystemTime(START + minute * MINUTE);
    t.service.beginTick();
    const asked: string[] = [];
    const proven: string[] = [];
    for (const id of orders) {
      const before = t.confirm.mock.calls.length;
      if ((await t.service.proofOf(id)) !== null) proven.push(id);
      if (t.confirm.mock.calls.length > before) asked.push(id);
    }
    return { asked, proven };
  }

  const BAD = 'BAD-1';
  const bad = () =>
    late((id, orderId) => (orderId.startsWith('BAD') ? reject() : delivered(id, orderId)));
  const reject = () => Promise.reject(new Error('HTTP 500'));

  it('one order that always fails does not cost the orders after it their turn', async () => {
    const t = bad();
    const first = await tick(t, 0, [BAD, 'GOOD-2', 'GOOD-3']);
    expect(first.proven).toEqual(['GOOD-2', 'GOOD-3']);
  });

  it('it is asked again later and later, at most every 6 hours', async () => {
    const t = bad();
    const askedAt: number[] = [];
    for (let minute = 0; minute <= 24 * 60; minute += 5) {
      if ((await tick(t, minute, [BAD])).asked.length > 0) askedAt.push(minute);
    }
    expect(askedAt).toEqual([0, 15, 45, 105, 225, 465, 825, 1185]);
  });

  it('three orders failing in a row: the supplier is left alone, the next tick goes on', async () => {
    const t = bad();
    const orders = ['BAD-1', 'BAD-2', 'BAD-3', 'GOOD-4'];
    expect((await tick(t, 0, orders)).asked).toEqual(['BAD-1', 'BAD-2', 'BAD-3']);
    const next = await tick(t, 10, orders);
    expect(next).toEqual({ asked: ['GOOD-4'], proven: ['GOOD-4'] });
  });

  it('more orders than one tick can ask: each gets its turn (audit Y-6)', async () => {
    const t = late(pending);
    const page = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id }));
    const askedIn = async (minute: number) => {
      const ids = t.service.fairOrder(page).map(({ id }) => id);
      // Two questions use up the tick.
      return (await tick(t, minute, ids.slice(0, 2))).asked;
    };
    expect(await askedIn(0)).toEqual(['a', 'b']);
    expect(await askedIn(10)).toEqual(['c', 'd']);
    expect(await askedIn(20)).toEqual(['e', 'a']);
    expect(await askedIn(30)).toEqual(['b', 'c']);
  });

  it('our own budget was empty: no outage, asked again at the usual time (n-1)', async () => {
    const t = late(() => Promise.reject(new SupplierNotAskedError()));
    const orders = ['a', 'b', 'c', 'd'];
    expect((await tick(t, 0, orders)).asked).toEqual(orders);
    expect((await tick(t, 5, orders)).asked).toEqual(orders);
  });

  it('an outage: after three orders nobody else is asked in this tick', async () => {
    const t = late(reject);
    const { asked } = await tick(t, 0, ['a', 'b', 'c', 'd', 'e']);
    expect(asked).toEqual(['a', 'b', 'c']);
  });
});

it('a tick that used up its time asks nobody', async () => {
  jest.useFakeTimers({ now: 1_000_000_000, doNotFake: ['setTimeout', 'clearTimeout', 'nextTick'] });
  const { service, confirm } = late(delivered);
  jest.setSystemTime(1_000_000_000 + 30_000);
  await expect(service.proofOf(ORDER)).resolves.toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});
