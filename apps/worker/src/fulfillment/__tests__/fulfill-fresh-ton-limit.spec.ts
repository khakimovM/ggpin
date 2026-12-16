import { beginCell } from '@ton/core';
import { buildTestEnv } from '../../config/__tests__/test-env';
import type { NewAttempt } from '../attempts.repository';
import { FreshAttempt } from '../fulfill-fresh';
import type { RunOrder } from '../order-state.repository';
import { SupplierPause } from '../supplier-pause';
import { TIMING, attempt } from './supplier-order-fakes';

// SUPPLIER_MAX_DAILY_MICRO_USDT is micro-USDT. Compared with a sum of nanotons it would hold every
// Stars and Premium order after half a TON a day, so a TON-paid order carries no supplier limit
// (its limits are the TON module's).

const PAYEE = `0:${'ab'.repeat(32)}`;
const PAYLOAD = beginCell().storeUint(0, 32).endCell().toBoc().toString('base64');
const LINK = 2_000_000_000;

const order: RunOrder = {
  id: 'cm9orderid000000000000002',
  userId: 'user1',
  status: 'PROCESSING',
  statusReason: null,
  productId: 'prod1',
  productSlug: 'stars',
  skuId: 'sku1',
  quantity: 50,
  fields: { username: 'synthetic_user' },
  providerRef: 'FRAGMENT:synthetic-handle',
  costCurrency: 'TON',
  costMinor: 1_000_000_000n,
  maxCostMinor: 1_100_000_000n,
  priceTiyin: 1_500_000n,
  discountTiyin: 0n,
  supplierCode: null,
  createdAt: new Date(),
};

it('a TON-paid order never carries the supplier limit in micro-USDT', async () => {
  const prepared = {
    adapter: 'FRAGMENT',
    costCurrency: 'TON',
    costMinor: order.costMinor,
    request: {
      ton: {
        toAddress: PAYEE,
        amountNano: order.costMinor.toString(),
        payloadBoc: PAYLOAD,
        linkValidUntilSec: LINK,
      },
    },
    externalRef: null,
  };
  const adapter = {
    code: 'FRAGMENT',
    costCurrency: 'TON',
    prepare: () => Promise.resolve({ status: 'READY', prepared }),
  };
  const createSending = jest.fn((_input: NewAttempt) =>
    Promise.resolve({ kind: 'CREATED', attempt: attempt() } as const),
  );
  const hold = jest.fn(() => Promise.resolve('event1'));
  const payTon = jest.fn(() => Promise.resolve('DONE'));
  const paySupplier = jest.fn(() => Promise.resolve('DONE'));
  const deps = [
    { hold, heldAtMs: () => Promise.resolve(0) },
    { createSending },
    { lastOwnerRelease: () => Promise.resolve(null) },
    { pick: () => Promise.resolve(adapter) },
    { run: payTon },
    { run: paySupplier },
    { send: () => Promise.resolve() },
    {},
    {},
    new SupplierPause(TIMING),
    { afterSendingCommitted: () => Promise.resolve() },
    buildTestEnv({ SUPPLIER_MAX_DAILY_MICRO_USDT: '7000000' }),
    new Set([PAYEE]),
  ] as unknown as ConstructorParameters<typeof FreshAttempt>;

  await expect(new FreshAttempt(...deps).run(order, [], false)).resolves.toBe('DONE');

  expect(hold).not.toHaveBeenCalled();
  expect(createSending).toHaveBeenCalledWith(
    expect.objectContaining({ supplierDailyMaxMicroUsdt: null }),
  );
  expect(payTon).toHaveBeenCalledTimes(1);
  expect(paySupplier).not.toHaveBeenCalled();
});
