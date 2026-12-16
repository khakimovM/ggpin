import { Logger } from '@nestjs/common';
import { AdapterTransientError } from '../../adapters/fulfillment-adapter';
import { buildTestEnv } from '../../config/__tests__/test-env';
import type { AttemptRow, CreateResult, NewAttempt } from '../attempts.repository';
import { FreshAttempt } from '../fulfill-fresh';
import type { RunOrder } from '../order-state.repository';
import { SupplierPause } from '../supplier-pause';
import { TIMING, attempt } from './supplier-order-fakes';

// D-108 (2), (7): before the one POST. A supplier without an idempotency key gets one order in the
// life of ours, and nothing over its daily limit; both are holds, decided before anything is sent.

const ORDER = 'cm9orderid000000000000001';
const order: RunOrder = {
  id: ORDER,
  userId: 'user1',
  status: 'PROCESSING',
  statusReason: null,
  productId: 'prod1',
  productSlug: 'pubg',
  skuId: 'sku1',
  quantity: 60,
  fields: { playerId: '5123456789' },
  providerRef: 'SUP:5123456789',
  costCurrency: 'USDT',
  costMinor: 900_000n,
  maxCostMinor: 950_000n,
  priceTiyin: 1_500_000n,
  discountTiyin: 0n,
  supplierCode: { adapter: 'SUP', priced: 'pubg/60', current: 'pubg/60' },
  createdAt: new Date(),
};

beforeEach(() => jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined));
afterEach(() => jest.restoreAllMocks());

async function run(options: {
  previous?: readonly AttemptRow[];
  externalRef?: string;
  created?: CreateResult;
  keyed?: boolean;
  /** The supplier left an earlier `send` unclear a moment ago. */
  paused?: boolean;
  queuedAt?: Date;
  /** The customer has too many unresolved orders there already. */
  reviewsFull?: boolean;
  prepare?: () => Promise<unknown>;
}) {
  const prepared = {
    adapter: 'SUP',
    costCurrency: 'USDT',
    costMinor: 900_000n,
    request: {},
    externalRef: options.externalRef ?? `buy-${ORDER}`,
  };
  const prepare = jest.fn(
    options.prepare ?? (() => Promise.resolve({ status: 'READY', prepared })),
  );
  const adapter = {
    code: 'SUP',
    costCurrency: 'USDT',
    ...(options.keyed === true
      ? {}
      : { supplierOrders: { prepareTimeoutMs: 20, sendTimeoutMs: 1_000, readTimeoutMs: 1_000 } }),
    prepare,
  };
  const pause = new SupplierPause({ ...TIMING, supplierReadPauseMs: 30_000 });
  if (options.paused === true) pause.sendUnclear('SUP');
  const hold = jest.fn((..._args: unknown[]) => Promise.resolve('event1'));
  const createSending = jest.fn((_input: NewAttempt) =>
    Promise.resolve(options.created ?? ({ kind: 'CREATED', attempt: attempt() } as const)),
  );
  const customerReviewsFull = jest.fn((..._args: unknown[]) =>
    Promise.resolve(options.reviewsFull ?? false),
  );
  const pay = jest.fn(() => Promise.resolve('DONE'));
  const send = jest.fn((_notices: readonly { alert?: string }[]) => Promise.resolve());
  const pick = jest.fn((..._args: unknown[]) => Promise.resolve(adapter));
  const deps = [
    {
      hold,
      heldAtMs: () => Promise.resolve(0),
      queuedAt: () => Promise.resolve(options.queuedAt ?? new Date()),
    },
    { createSending, customerReviewsFull },
    { lastOwnerRelease: () => Promise.resolve(null) },
    { pick },
    {},
    { run: pay },
    { send },
    {},
    {},
    pause,
    { afterSendingCommitted: () => Promise.resolve() },
    buildTestEnv({ SUPPLIER_MAX_DAILY_MICRO_USDT: '7000000' }),
    new Set<string>(),
  ] as unknown as ConstructorParameters<typeof FreshAttempt>;
  const step = await new FreshAttempt(...deps).run(order, options.previous ?? [], false);
  return { step, hold, prepare, createSending, customerReviewsFull, pay, send, pick };
}

it('the first attempt is committed with the daily limit, then paid', async () => {
  const t = await run({});
  expect(t.step).toBe('DONE');
  expect(t.createSending).toHaveBeenCalledWith(
    expect.objectContaining({
      externalRef: `buy-${ORDER}`,
      costMinor: 900_000n,
      supplierDailyMaxMicroUsdt: 7_000_000n,
      countsCustomerReviews: true,
    }),
  );
  expect(t.pay).toHaveBeenCalledTimes(1);
  expect(t.hold).not.toHaveBeenCalled();
});

it.each(['FAILED', 'CONFIRMED'] as const)(
  'an earlier attempt (%s) used up the one POST: HELD, nothing is committed or sent',
  async (status) => {
    const t = await run({ previous: [attempt({ status, error: 'NOT_SENT' })] });
    expect(t.hold).toHaveBeenCalledWith(
      ORDER,
      'ADAPTER_ERROR',
      expect.stringContaining('SUPPLIER_ORDER_ALREADY_TRIED'),
    );
    expect(t.createSending).not.toHaveBeenCalled();
    expect(t.pay).not.toHaveBeenCalled();
  },
);

it('our reference does not name the order: HELD (the unique key could not stop a second one)', async () => {
  const t = await run({ externalRef: 'buy-random-1' });
  expect(t.hold).toHaveBeenCalledWith(
    ORDER,
    'ADAPTER_ERROR',
    expect.stringContaining('SUPPLIER_REFERENCE_WITHOUT_ORDER_ID'),
  );
  expect(t.createSending).not.toHaveBeenCalled();
});

it('a supplier with an idempotency key keeps its further attempts', async () => {
  const t = await run({ previous: [attempt({ status: 'FAILED' })], keyed: true });
  expect(t.createSending).toHaveBeenCalledWith(
    expect.objectContaining({ countsCustomerReviews: false }),
  );
  expect(t.createSending).toHaveBeenCalledTimes(1);
  expect(t.pay).toHaveBeenCalledTimes(1);
});

it('too many unresolved orders of the customer (F-1): HELD before the supplier is asked anything', async () => {
  const t = await run({ reviewsFull: true });
  expect(t.customerReviewsFull).toHaveBeenCalledWith('SUP', ORDER);
  expect(t.hold).toHaveBeenCalledWith(
    ORDER,
    'NO_ADAPTER',
    expect.stringContaining('CUSTOMER_REVIEWS'),
  );
  expect(t.prepare).not.toHaveBeenCalled();
  expect(t.createSending).not.toHaveBeenCalled();
  // An adapter with an idempotency key (Stars, Premium): the question is not asked.
  const keyed = await run({ reviewsFull: true, keyed: true });
  expect(keyed.customerReviewsFull).not.toHaveBeenCalled();
  expect(keyed.pay).toHaveBeenCalledTimes(1);
});

it('one that became too many meanwhile (E-1): the SENDING commit refuses, nothing is sent', async () => {
  const t = await run({ created: { kind: 'CUSTOMER_REVIEWS' } });
  expect(t.hold).toHaveBeenCalledWith(
    ORDER,
    'NO_ADAPTER',
    expect.stringContaining('CUSTOMER_REVIEWS'),
  );
  expect(t.pay).not.toHaveBeenCalled();
});

it('over the daily limit: HELD LIMIT_DAILY, not paid, and not the TON wallet alert', async () => {
  const t = await run({ created: { kind: 'SUPPLIER_DAILY_LIMIT' } });
  expect(t.hold).toHaveBeenCalledWith(
    ORDER,
    'LIMIT_DAILY',
    expect.stringContaining('SUPPLIER_MAX_DAILY_MICRO_USDT'),
  );
  expect(t.pay).not.toHaveBeenCalled();
  const alerts = t.send.mock.calls.flatMap(([notices]) => notices.map((n) => n.alert));
  expect(alerts).toContain('held');
  expect(alerts).not.toContain('tonDailyLimit');
});

describe('a supplier that is left alone (audit L-1)', () => {
  it('the new order waits outside the queue: nothing asked, committed, held or sent', async () => {
    const t = await run({ paused: true });
    expect(t.step).toEqual({ waitMs: expect.any(Number) as number });
    const { waitMs } = t.step as { waitMs: number };
    expect(waitMs).toBeGreaterThan(29_000);
    expect(waitMs).toBeLessThanOrEqual(30_000);
    for (const call of [t.prepare, t.createSending, t.pay, t.hold, t.send]) {
      expect(call).not.toHaveBeenCalled();
    }
  });

  it('an order that has waited too long since it was LAST queued is HELD (audit Y-4)', async () => {
    const t = await run({ paused: true, queuedAt: new Date(Date.now() - 2_700_000) });
    expect(t.hold).toHaveBeenCalledWith(ORDER, 'NO_ADAPTER', expect.any(String));
    expect(t.createSending).not.toHaveBeenCalled();
  });

  it('one that never answers before the payment: the job tries again, nothing is committed', async () => {
    const never = () => new Promise<never>(() => undefined);
    await expect(run({ prepare: never })).rejects.toThrow(AdapterTransientError);
  });

  it('a payout of another kind (an idempotency key) does not wait', async () => {
    const t = await run({ paused: true, keyed: true });
    expect(t.step).toBe('DONE');
    expect(t.pay).toHaveBeenCalledTimes(1);
  });
});
