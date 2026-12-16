import { Logger } from '@nestjs/common';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { contextOf } from '../fulfill-context';
import { FreshAttempt } from '../fulfill-fresh';
import { OrderStateRepository, type RunOrder } from '../order-state.repository';

// D-108 (1): the supplier is sent the code the customer's quote was priced for, and nothing at all
// once the pack has another code. Stars and Premium (TON) never even read the quote: the production
// role could read nothing of "Quote" before this change, and their payout must not depend on it.

const CREATED = new Date('2026-06-01T12:00:00.000Z');
const ROW = {
  id: 'order1',
  userId: 'user1',
  status: 'PROCESSING',
  statusReason: null,
  productId: 'prod1',
  product: { slug: 'some-game' },
  skuId: 'sku1',
  quantity: 60,
  recipient: { playerId: '0012345', displayName: 'Player' },
  providerRef: 'SIM_GAMES:sim_0012345',
  costMinor: 900_000n,
  maxCostMinor: 950_000n,
  priceTiyin: 1_500_000n,
  discountTiyin: 0n,
  createdAt: CREATED,
};

interface Link {
  readonly adapter?: string;
  readonly skuId?: string | null;
  readonly priced: string | null;
  readonly current: string | null;
}

async function loaded(costCurrency: string, link: Link) {
  const links = jest.fn(() =>
    Promise.resolve({
      quote: {
        costSnapshot: {
          adapter: link.adapter ?? 'SIM_GAMES',
          skuId: link.skuId === undefined ? 'sku1' : link.skuId,
          supplierSku: link.priced,
        },
      },
      sku: { supplierSku: link.current },
    }),
  );
  const order = {
    findUnique: () => Promise.resolve({ ...ROW, costCurrency }),
    findUniqueOrThrow: links,
  };
  const prisma = { client: { order } } as unknown as PrismaService;
  const run = await new OrderStateRepository(prisma).load('order1');
  if (run === null) throw new Error('not loaded');
  return { run, links };
}

describe('the order and its context', () => {
  it('a supplier order is sent the PRICED code, not the code of the pack now', async () => {
    const { run } = await loaded('USDT', { priced: 'pubg/60', current: 'pubg/325' });
    expect(run.supplierCode).toEqual({
      adapter: 'SIM_GAMES',
      priced: 'pubg/60',
      current: 'pubg/325',
    });
    expect(contextOf(run, 1).sku).toEqual({ id: 'sku1', quantity: 60, supplierSku: 'pubg/60' });
  });

  it('a TON order (Fragment) never reads the quote and has no code', async () => {
    const { run, links } = await loaded('TON', { priced: null, current: 'typed by an admin' });
    expect(links).not.toHaveBeenCalled();
    expect(contextOf(run, 1).sku).toEqual({ id: 'sku1', quantity: 60 });
  });

  it('a USDT order priced by a product-level row (the Stars backup) has no code', async () => {
    const link = { adapter: 'RESELLER_STARS', skuId: null, priced: null, current: 'x' };
    expect((await loaded('USDT', link)).run.supplierCode).toBeNull();
  });
});

describe('a fresh attempt', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  async function runFresh(order: RunOrder, adapterCode = 'SIM_GAMES') {
    const prepare = jest.fn((_context: unknown) =>
      Promise.resolve({ status: 'REFUSED', reason: 'the test stops here', code: 'PRODUCT' }),
    );
    const validateRecipient = jest.fn();
    const adapter = { code: adapterCode, costCurrency: 'USDT', prepare, validateRecipient };
    const pick = jest.fn(() => Promise.resolve(adapter));
    const hold = jest.fn(() => Promise.resolve('event1'));
    const createSending = jest.fn();
    type Deps = ConstructorParameters<typeof FreshAttempt>;
    const deps = [
      { hold, heldAtMs: () => Promise.resolve(0) },
      { createSending },
      {},
      { pick },
      {},
      {},
      { send: () => Promise.resolve() },
      {},
      {},
      { beforeNewOrder: () => null },
      {},
      {},
      new Set<string>(),
    ] as unknown as Deps;
    await expect(new FreshAttempt(...deps).run(order, [], false)).resolves.toBe('DONE');
    expect(createSending).not.toHaveBeenCalled();
    return { prepare, pick, hold, validateRecipient };
  }

  it('the code is unchanged: the adapter prepares exactly that code', async () => {
    const { run } = await loaded('USDT', { priced: 'pubg/60', current: 'pubg/60' });
    const { prepare } = await runFresh(run);
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ sku: { id: 'sku1', quantity: 60, supplierSku: 'pubg/60' } }),
    );
  });

  it.each([
    ['changed', 'pubg/60', 'pubg/325'],
    ['removed', 'pubg/60', null],
    ['never recorded', null, 'pubg/60'],
    ['missing on both sides', null, null],
  ])('the code was %s: HELD, no supplier is asked anything', async (_why, priced, current) => {
    const { run } = await loaded('USDT', { priced, current });
    const { prepare, pick, hold } = await runFresh(run);
    expect(hold).toHaveBeenCalledWith(
      'order1',
      'ADAPTER_ERROR',
      expect.stringContaining('SUPPLIER_SKU_CHANGED'),
    );
    expect(pick).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });

  it('a code never goes to a supplier that did not price it: HELD until that one is back', async () => {
    const { run } = await loaded('USDT', { priced: 'pubg/60', current: 'pubg/60' });
    const { prepare, hold, validateRecipient } = await runFresh(run, 'OTHER_SUPPLIER');
    expect(hold).toHaveBeenCalledWith('order1', 'NO_ADAPTER', expect.any(String));
    expect(validateRecipient).not.toHaveBeenCalled();
    expect(prepare).not.toHaveBeenCalled();
  });
});
