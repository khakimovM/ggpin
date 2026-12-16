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
  const now = () => new Date(Date.now());

  it('waits exactly as long as the pause, and not at all without one', () => {
    const pause = pauseOf();
    expect(pause.beforeNewOrder(adapter, now())).toBeNull();
    pause.sendUnclear('SUP');
    expect(pause.beforeNewOrder(adapter, now())).toEqual({ kind: 'WAIT', step: { waitMs: BASE } });
  });

  it('gives up (a hold) when it already waited as long as an order may be followed', () => {
    const pause = pauseOf();
    pause.sendUnclear('SUP');
    const old = new Date(Date.now() - TIMING.supplierConfirmTimeoutMs);
    expect(pause.beforeNewOrder(adapter, old)).toMatchObject({
      kind: 'HOLD',
      reason: 'NO_ADAPTER',
    });
  });

  it('for an adapter without `supplierOrders` (Stars, Premium) never waits', () => {
    const pause = pauseOf();
    pause.sendUnclear('SUP');
    const { supplierOrders: _none, ...keyed } = adapter;
    expect(pause.beforeNewOrder(keyed satisfies FulfillmentAdapter, now())).toBeNull();
  });
});
