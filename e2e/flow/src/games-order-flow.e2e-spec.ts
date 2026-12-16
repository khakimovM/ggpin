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
import { fixedPriceFlowKit } from './fixed-price-flow.kit';
import { FlowWorkerSide } from './flow-worker-side';
import {
  CODE,
  COST_MICRO_USDT,
  DIAMONDS,
  createGameProduct,
  syncGamePrices,
} from './games-flow.fixtures';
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

/** 1.29 USDT x 12 650 so'm + 10 % = 17 950.35 so'm, up to a whole so'm. */
const PRICE = 1_795_100n;
/** Leading zeros and more digits than a safe integer holds: an id that became a number is lost. */
const FIELDS = { playerId: '0012345678901234567', zone: '0231' };

beforeAll(async () => {
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('network access in a dry-run test');
  });
  ({ productId, skuId } = await createGameProduct(e2e.db()));
  fxRateId = await syncGamePrices(e2e.db(), { productId, skuId });
  checksBefore = await queueJobIds(checkQueue());
  worker = await FlowWorkerSide.boot();
});

/** The recipient check, then POST /quotes for the pack: the raw answer. */
async function quoteReply(
  bearer: Record<string, string>,
  input: Readonly<Record<string, string>> = FIELDS,
) {
  const checked = await e2e.send('POST', '/recipients/validate', bearer, {
    productId,
    input,
  });
  expect(checked.status).toBe(200);
  const { recipientToken } = ValidateRecipientResponseSchema.parse(checked.body.data);
  return e2e.send('POST', '/quotes', bearer, { productId, skuId, recipientToken });
}

/** An order of one player, paid from the wallet and run by the worker once. */
async function ordered(input: Readonly<Record<string, string>>) {
  if (worker === undefined) throw new Error('the worker side is not booted');
  const user = await buyer('uz', 5_000_000n);
  const quoted = await quoteReply(user.bearer, input);
  expect(quoted.status).toBe(201);
  const created = await placed(user, QuoteResponseSchema.parse(quoted.body.data).quoteId);
  expect(await walletOf(user)).toBe((user.funded - PRICE).toString());
  await expect(worker.fulfil(created.id)).resolves.toBe('DONE');
  const taken = worker.script.gameOrders
    .all()
    .filter((order) => order.ourRef === `sim-games-${created.id}`);
  return { user, created, taken };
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

  it('D-108: the supplier finally reports `failed`: REFUNDED, the whole price is back, once', async () => {
    const { user, created, taken } = await ordered({ playerId: '5000012345678', zone: '0231' });
    expect(taken).toHaveLength(1);
    expect((await detail(user, created.id)).status).toBe('REFUNDED');
    const entries = (await ledgerOf(user.id)).filter(([, , , ref]) => ref === created.id);
    expect(entries).toEqual([
      ['PURCHASE', -PRICE, 'ORDER', created.id],
      ['REFUND', PRICE, 'ORDER', created.id],
    ]);
    expect(await walletOf(user)).toBe(user.funded.toString());
    const [attempt] = await e2e.db().fulfillmentAttempt.findMany({
      where: { orderId: created.id },
    });
    expect(attempt).toMatchObject({ status: 'FAILED', supplierOrderId: taken[0]?.id });
  });

  it('D-108: the answer to the POST is lost: found in the supplier list, DELIVERED, sent once', async () => {
    const { user, created, taken } = await ordered({ playerId: '4080112345678', zone: '0231' });
    expect(taken).toHaveLength(1);
    expect((await detail(user, created.id)).status).toBe('DELIVERED');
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
