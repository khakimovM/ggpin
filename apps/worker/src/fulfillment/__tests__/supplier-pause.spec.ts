import { Logger } from '@nestjs/common';
import type { FulfillmentAdapter } from '../../adapters/fulfillment-adapter';
import { SUPPLIER_PAUSE_MAX_MS, SupplierPause, doublingMs } from '../supplier-pause';
import { TIMING, setup } from './supplier-order-fakes';

// D-108 (audit L-1, review MAJOR 2): when a whole supplier is left alone, and when only one order is.

const START = 1_000_000_000;
const BASE = 30_000;
const pauseOf = () => new SupplierPause({ ...TIMING, supplierReadPauseMs: BASE });

beforeEach(() => {
  jest.useFakeTimers({ now: START });
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('one order failing again and again never pauses its supplier', () => {
  const pause = pauseOf();
  for (let i = 0; i < 50; i += 1) pause.readFailed('SUP', 'bad');
  expect(pause.remainingMs('SUP')).toBe(0);
});

it('three orders without an answer in between do; an answer starts the count again', () => {
  const pause = pauseOf();
  pause.readFailed('SUP', 'a');
  pause.readFailed('SUP', 'b');
  pause.answered('SUP');
  pause.readFailed('SUP', 'c');
  pause.readFailed('SUP', 'd');
  expect(pause.remainingMs('SUP')).toBe(0);
  pause.readFailed('SUP', 'e');
  expect(pause.remainingMs('SUP')).toBe(BASE);
  expect(pause.remainingMs('OTHER')).toBe(0);
});

it('an unclear send pauses at once; a pause that repeats doubles, up to the cap', () => {
  const pause = pauseOf();
  const seen = [1, 2, 3, 4, 5, 6].map(() => {
    pause.sendUnclear('SUP');
    const ms = pause.remainingMs('SUP');
    jest.setSystemTime(Date.now() + ms);
    return ms;
  });
  expect(seen).toEqual([30_000, 60_000, 120_000, 240_000, 300_000, 300_000]);
  expect(pause.remainingMs('SUP')).toBe(0);
});

describe('the pause of an unclear send (audit Y-3)', () => {
  it('no answer to a read ends or shortens it; a clear send answer does', () => {
    const pause = pauseOf();
    pause.sendUnclear('SUP');
    pause.answered('SUP');
    expect(pause.remainingMs('SUP')).toBe(BASE);
    // Reads go on: they are how the unclear order is found.
    expect(pause.readRemainingMs('SUP')).toBe(0);
    pause.sendAnswered('SUP');
    expect(pause.remainingMs('SUP')).toBe(0);
  });

  it('an answered read in between does not make the next one shorter', () => {
    const pause = pauseOf();
    pause.sendUnclear('SUP');
    jest.setSystemTime(START + BASE);
    pause.answered('SUP');
    pause.sendUnclear('SUP');
    expect(pause.remainingMs('SUP')).toBe(2 * BASE);
  });

  it('a clear send ends a read pause too', () => {
    const pause = pauseOf();
    for (const id of ['a', 'b', 'c']) pause.readFailed('SUP', id);
    expect(pause.readRemainingMs('SUP')).toBe(BASE);
    pause.sendAnswered('SUP');
    expect(pause.remainingMs('SUP')).toBe(0);
  });
});

it('after a pause the count starts anew: one known bad order does not renew it', () => {
  const pause = pauseOf();
  for (const id of ['a', 'b', 'c']) pause.readFailed('SUP', id);
  jest.setSystemTime(START + BASE);
  pause.readFailed('SUP', 'a');
  expect(pause.remainingMs('SUP')).toBe(0);
});

it('doublingMs', () => {
  expect([0, 1, 2, 3].map((n) => doublingMs(10, n, 1_000))).toEqual([10, 10, 20, 40]);
  expect(doublingMs(BASE, 10_000, SUPPLIER_PAUSE_MAX_MS)).toBe(SUPPLIER_PAUSE_MAX_MS);
  expect(doublingMs(0, 5, 1_000)).toBe(0);
});

describe('a new order', () => {
  const { adapter } = setup();
  const queuedAgo = (ms: number) => () => Promise.resolve(new Date(Date.now() - ms));
  const now = queuedAgo(0);

  it('waits exactly as long as the pause; without one the database is not even asked', async () => {
    const pause = pauseOf();
    const queuedAt = jest.fn(now);
    expect(await pause.beforeNewOrder(adapter, queuedAt)).toBeNull();
    expect(queuedAt).not.toHaveBeenCalled();
    pause.sendUnclear('SUP');
    const waits = { kind: 'WAIT', step: { waitMs: BASE } };
    expect(await pause.beforeNewOrder(adapter, queuedAt)).toEqual(waits);
  });

  it('gives up (a hold) when it already waited as long as an order may be followed', async () => {
    const pause = pauseOf();
    pause.sendUnclear('SUP');
    const old = queuedAgo(TIMING.supplierConfirmTimeoutMs);
    expect(await pause.beforeNewOrder(adapter, old)).toMatchObject({
      kind: 'HOLD',
      reason: 'NO_ADAPTER',
    });
  });

  it('for an adapter without `supplierOrders` (Stars, Premium) never waits', async () => {
    const pause = pauseOf();
    pause.sendUnclear('SUP');
    const { supplierOrders: _none, ...keyed } = adapter;
    expect(await pause.beforeNewOrder(keyed satisfies FulfillmentAdapter, now)).toBeNull();
  });
});
