import { randomBytes } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import {
  QUEUES,
  QuoteResponseSchema,
  ValidateRecipientResponseSchema,
  walletCacheKey,
} from '@repo/shared';
import type { Queue } from 'bullmq';
import {
  queueJobIds,
  removeJobsAddedSince,
} from '../../../apps/api/src/infra/queue/__tests__/queue-jobs-cleanup';
import { FakeSender } from '../../../apps/api/src/modules/notifications/__tests__/tg-outbox.e2e-helpers';
import { TG_OUTBOX_SENDER } from '../../../apps/api/src/modules/notifications/tg-outbox.sender';
import { orderCreateLimitKey } from '../../../apps/api/src/modules/orders/orders.service';
import { usePaymentsE2e } from '../../../apps/api/src/modules/payments/__tests__/payments-e2e.helpers';
import { flowKit } from '../../../apps/api/src/modules/payments/__tests__/topup-flow.helpers';
import { quoteLimitKey } from '../../../apps/api/src/modules/quotes/quotes.service';
import { recipientCheckLimitKey } from '../../../apps/api/src/modules/recipients/recipients.service';
import { SimulatedGamesPrices } from '../../../apps/worker/src/adapters/simulator/simulated-games-prices';
import { buildE2eEnv } from '../../../apps/worker/src/config/__tests__/e2e-env';
import { CostSyncService } from '../../../apps/worker/src/pricing-sync/cost-sync.service';
import { SIMULATED_FX_RATES } from '../../../apps/worker/src/pricing-sync/fx-sources/simulated-fx.source';
import { fixedPriceFlowKit } from './fixed-price-flow.kit';
import { FlowWorkerSide } from './flow-worker-side';
import { endpointOf, installNetGuard } from './stars-net-guard';

// D-107: a Mobile Legends shaped order (player id + zone) through the WHOLE system in one process on
// the real `_test` Postgres and Redis DB 15, dry run only: the worker's cost sync prices the pack
// from the simulated game supplier -> POST /recipients/validate (the REAL worker consumer) ->
// POST /quotes -> POST /orders -> the worker's real processor (send -> confirm, paid in USDT) ->
// DELIVERED. The other suites cover the rest: the API side of a game recipient
// (orders-game-recipient.e2e-spec.ts), refunds and retries (Stars, Premium), the supplier's
// unhappy answers (simulated-games.spec.ts).
//
// The suite makes its own product and never touches a seeded one. The product is switched off
// afterwards, not deleted: the order references it, and the cost and FX rows, for good. The FX row
// equals what every dry-run price sync writes (same rate, same `simulator` label).
// Declared BEFORE usePaymentsE2e: its afterAll closes the app; this cleanup still needs it.
afterAll(async () => {
  try {
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(guard.refused).toEqual([]);
    expect(guard.allowed()).toBeGreaterThan(0);
    fetchSpy?.mockRestore();
    await worker?.close(orderIds);
    await removeJobsAddedSince(checkQueue(), checksBefore);
    const keys = userIds.flatMap((id) => [
      walletCacheKey(id),
      orderCreateLimitKey(id),
      quoteLimitKey(id),
      recipientCheckLimitKey(id),
    ]);
    if (keys.length > 0) await e2e.redis().del(...keys);
  } finally {
    if (productId !== '') {
      await e2e.db().product.update({ where: { id: productId }, data: { isActive: false } });
    }
  }
});

const e2e = usePaymentsE2e({
  env: { MINI_APP_URL: 'https://app.ggpin.test/tg' },
  overrides: [{ provide: TG_OUTBOX_SENDER, useValue: new FakeSender() }],
});
const guard = installNetGuard([endpointOf(e2e.env.DATABASE_URL), endpointOf(e2e.env.REDIS_URL)]);
afterAll(() => guard.restore());
const { walletOf, ledgerSum } = flowKit(e2e, new Set<string>());
const userIds: string[] = [];
const orderIds = new Set<string>();
let worker: FlowWorkerSide | undefined;
let fetchSpy: jest.SpyInstance | undefined;
let checksBefore = new Set<string>();
let productId = '';
let skuId = '';
let fxRateId = '';

const checkQueue = (): Queue => e2e.app().get<Queue>(getQueueToken(QUEUES.VALIDATE_RECIPIENT));
const { buyer, catalogOf, placed, detail, ledgerOf } = fixedPriceFlowKit({
  e2e,
  productId: () => productId,
  userIds,
  orderIds,
});

const DIAMONDS = 86;
/** The supplier's code of the pack (D-108): priced with it, sent with it. */
const CODE = 'sim-mlbb/86';
/** 86 x 0.015 USDT = 1.29 USDT. */
const COST_MICRO_USDT = 1_290_000n;
/** 1.29 USDT x 12 650 so'm + 10 % = 17 950.35 so'm, up to a whole so'm. */
const PRICE = 1_795_100n;
/** Leading zeros and more digits than a safe integer holds: an id that became a number is lost. */
const FIELDS = { playerId: '0012345678901234567', zone: '0231' };

async function createProduct(): Promise<void> {
  const tag = randomBytes(4).toString('hex');
  const product = await e2e.db().product.create({
    data: {
      slug: `flow-game-${tag}`,
      category: { create: { slug: `flow-game-cat-${tag}`, nameUz: 'Game', nameRu: 'Game' } },
      nameUz: 'Flow Game',
      nameRu: 'Flow Game',
      imageUrl: 'https://example.test/game.png',
      deliveryType: 'GAME_ID',
      inputSchema: [
        { key: 'playerId', type: 'digits', min: 5, max: 20, label: 'fields.playerId' },
        { key: 'zone', type: 'digits', min: 3, max: 5, label: 'fields.zone' },
      ],
      isActive: true,
      allowCustomQty: false,
      routes: { create: { adapter: 'SIM_GAMES', priority: 1 } },
      skus: {
        create: {
          quantity: DIAMONDS,
          labelUz: '86 💎',
          labelRu: '86 💎',
          supplierSku: CODE,
          markupBps: 1000,
        },
      },
    },
    include: { skus: true },
  });
  productId = product.id;
  skuId = product.skus[0]?.id ?? '';
}

/**
 * The worker's real cost sync over this suite's product alone, so no other product is repriced, and
 * the simulator's USDT rate. Reading the candidates and the route health are not covered here.
 */
async function syncPrices(): Promise<void> {
  const env = buildE2eEnv();
  const prices = new SimulatedGamesPrices(env);
  const sync = new CostSyncService(env, [prices], {
    listCostCandidates: () =>
      Promise.resolve([
        {
          productId,
          slug: 'flow-game',
          isActive: true,
          allowCustomQty: false,
          routes: [{ adapter: 'SIM_GAMES', isEnabled: true }],
          skus: [{ id: skuId, quantity: DIAMONDS, supplierSku: CODE, isActive: true }],
        },
      ]),
    insertCostSnapshots: async (rows) =>
      (await e2e.db().costSnapshot.createMany({ data: [...rows] })).count,
  });
  await expect(sync.run()).resolves.toEqual({ products: 1, snapshots: 1 });
  const fx = await e2e.db().fxRate.create({
    data: { pair: 'USDT_UZS', rate: SIMULATED_FX_RATES.USDT_UZS, source: 'simulator' },
  });
  fxRateId = fx.id;
}

beforeAll(async () => {
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('network access in a dry-run test');
  });
  await createProduct();
  await syncPrices();
  checksBefore = await queueJobIds(checkQueue());
  worker = await FlowWorkerSide.boot();
});

/** The recipient check, then POST /quotes for the pack: the raw answer. */
async function quoteReply(bearer: Record<string, string>) {
  const checked = await e2e.send('POST', '/recipients/validate', bearer, {
    productId,
    input: FIELDS,
  });
  expect(checked.status).toBe(200);
  const { recipientToken } = ValidateRecipientResponseSchema.parse(checked.body.data);
  return e2e.send('POST', '/quotes', bearer, { productId, skuId, recipientToken });
}

const setCode = (supplierSku: string) =>
  e2e.db().sku.update({ where: { id: skuId }, data: { supplierSku } });

describe('a game order, the whole flow (simulated game supplier)', () => {
  it('player id + zone: validate -> quote -> order -> worker -> DELIVERED, one top-up, one PURCHASE', async () => {
    if (worker === undefined) throw new Error('the worker side is not booted');
    const user = await buyer('uz', 5_000_000n);
    const displayName = `SimPlayer_${FIELDS.playerId}`;

    const checked = await e2e.send('POST', '/recipients/validate', user.bearer, {
      productId,
      input: FIELDS,
    });
    expect(checked.status).toBe(200);
    const recipient = ValidateRecipientResponseSchema.parse(checked.body.data);
    expect(recipient).toMatchObject({ displayName, warnings: [] });

    const quoted = await e2e.send('POST', '/quotes', user.bearer, {
      productId,
      skuId,
      recipientToken: recipient.recipientToken,
    });
    expect(quoted.status).toBe(201);
    const quote = QuoteResponseSchema.parse(quoted.body.data);
    expect(quote).toMatchObject({
      totalTiyin: PRICE.toString(),
      recipient: { displayName, fields: FIELDS },
    });
    // Priced in USDT from this suite's own rows, not from what another suite left behind.
    const row = await e2e.db().quote.findUniqueOrThrow({ where: { id: quote.quoteId } });
    expect(row).toMatchObject({ fxRateId, costCurrency: 'USDT', costMinor: COST_MICRO_USDT });

    const created = await placed(user, quote.quoteId);
    expect(created).toMatchObject({ status: 'PAID', skuId, quantity: DIAMONDS });
    expect(await walletOf(user)).toBe((user.funded - PRICE).toString());
    expect(await worker.hasFulfillJob(created.id)).toBe(true);

    const chainBefore = worker.executedOnChain();
    await expect(worker.fulfil(created.id)).resolves.toBe('DONE');

    const shown = await detail(user, created.id);
    expect(shown).toMatchObject({
      status: 'DELIVERED',
      recipient: { displayName, fields: FIELDS },
    });
    expect(shown.timeline.map((s) => s.status)).toEqual([
      'PAID',
      'QUEUED',
      'PROCESSING',
      'DELIVERED',
    ]);
    const attempts = await e2e.db().fulfillmentAttempt.findMany({
      where: { orderId: created.id },
      include: { tonTransfer: true },
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      adapter: 'SIM_GAMES',
      status: 'CONFIRMED',
      externalRef: `sim-games-${created.id}`,
      costMinor: COST_MICRO_USDT,
      request: { supplierSku: CODE },
      tonTransfer: null,
    });
    expect(worker.executedOnChain()).toBe(chainBefore); // a supplier order never touches TON

    const [topup] = await ledgerOf(user.id);
    expect(await ledgerOf(user.id)).toEqual([topup, ['PURCHASE', -PRICE, 'ORDER', created.id]]);
    expect(await ledgerSum(user.id)).toBe(user.funded - PRICE);
  });

  it('the pack code changes after the quote: HELD, nothing sent; no price until the code is priced', async () => {
    if (worker === undefined) throw new Error('the worker side is not booted');
    const user = await buyer('uz', 5_000_000n);
    const quoted = await quoteReply(user.bearer);
    expect(quoted.status).toBe(201);
    const { quoteId } = QuoteResponseSchema.parse(quoted.body.data);
    const created = await placed(user, quoteId);

    await setCode('sim-mlbb/172');
    try {
      await expect(worker.fulfil(created.id)).resolves.toBe('DONE');
      const order = await e2e.db().order.findUniqueOrThrow({
        where: { id: created.id },
        include: { attempts: true, events: { where: { to: 'HELD' } } },
      });
      expect([order.status, order.statusReason]).toEqual(['HELD', 'ADAPTER_ERROR']);
      expect(order.attempts).toEqual([]);
      expect(order.events.map((event) => event.note)).toEqual([
        expect.stringContaining('SUPPLIER_SKU_CHANGED'),
      ]);
      // The old code's price sells nothing under the new code: neither quoted nor shown.
      const refused = await quoteReply(user.bearer);
      expect([refused.status, refused.body.error?.code]).toEqual([503, 'PRICE_UNAVAILABLE']);
      expect((await catalogOf()).priceOf(skuId)).toBeNull();
    } finally {
      await setCode(CODE);
    }
    expect((await catalogOf()).priceOf(skuId)).toBe(PRICE.toString());
  });
});
