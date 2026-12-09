import { getQueueToken } from '@nestjs/bullmq';
import { QUEUES, fixedPriceFloorTiyin, unitDisplayPrice, walletCacheKey } from '@repo/shared';
import { Queue } from 'bullmq';
import {
  queueJobIds,
  removeJobsAddedSince,
} from '../../../apps/api/src/infra/queue/__tests__/queue-jobs-cleanup';
import { FakeSender } from '../../../apps/api/src/modules/notifications/__tests__/tg-outbox.e2e-helpers';
import { TG_OUTBOX_SENDER } from '../../../apps/api/src/modules/notifications/tg-outbox.sender';
import { orderCreateLimitKey } from '../../../apps/api/src/modules/orders/orders.service';
import { usePaymentsE2e } from '../../../apps/api/src/modules/payments/__tests__/payments-e2e.helpers';
import { flat, flowKit } from '../../../apps/api/src/modules/payments/__tests__/topup-flow.helpers';
import { quoteLimitKey } from '../../../apps/api/src/modules/quotes/quotes.service';
import { recipientCheckLimitKey } from '../../../apps/api/src/modules/recipients/recipients.service';
import { flowOwner, ownerTelegramId } from './fixed-price-flow.admin';
import { fixedPriceFlowKit } from './fixed-price-flow.kit';
import { FixedPriceWatchSide } from './fixed-price-watch-side';
import { FlowWorkerSide } from './flow-worker-side';
import {
  STARS_COST_NANO,
  STARS_PRICE,
  STAR_NANO,
  starsFlowCatalog,
  type StarsFlowCatalog,
} from './stars-flow.fixtures';
import { endpointOf, installNetGuard } from './stars-net-guard';

// D-87 (S7), the owner's fixed pack price through the WHOLE system in one process on the real
// `_test` Postgres and Redis DB 15, dry run only: the owner sets it with the real admin login and
// PATCH /admin/skus/:id -> the public catalog shows it -> POST /quotes locks it -> POST /orders
// charges exactly it -> the worker's real processor (Fragment simulator + in-memory TON chain)
// delivers. Then a typed quantity (proportional, up to a whole so'm), a cost rise after the quote
// (HELD, nothing paid out), a fixed price below the floor (quote 503, catalog null, the worker's
// watch alerts the owner) and the fixed price removed (the formula again).
// The suite's own Stars product (stars-flow.fixtures.ts): packs 50 and 100 (markup 10 %, minimum
// margin 0) on 0.0047 TON a Star at TON_UZS 40 000, i.e. 18 800 tiyin a Star:
//   50 pack: cost 940 000, formula 1 034 000;  100 pack: cost 1 880 000, formula 2 068 000.
// A FIXED price must clear (cost + 0.05 TON fee + minimum margin) / 0.95 (the worst-case
// rewards; shared `fixedPriceFloorTiyin`, SA M-1): 50 Stars 1 200 000, 75 Stars 1 694 737,
// 100 Stars 2 189 474 (the formula prices are not held to it).
// Declared BEFORE usePaymentsE2e: its afterAll closes the app; this cleanup still needs it.
afterAll(async () => {
  try {
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(guard.refused).toEqual([]);
    fetchSpy?.mockRestore();
    await watch?.close();
    await worker?.close(orderIds);
    await owner.close();
    await removeJobsAddedSince(checkQueue(), checksBefore);
    const keys = userIds.flatMap((id) => [
      walletCacheKey(id),
      orderCreateLimitKey(id),
      quoteLimitKey(id),
      recipientCheckLimitKey(id),
    ]);
    if (keys.length > 0) await e2e.redis().del(...keys);
    for (const id of outboxIds) await outbox?.remove(id).catch(() => 0);
    await outbox?.close();
  } finally {
    await catalog?.restore();
  }
});

const OWNER_CHAT = '700000041';
const ownerId = ownerTelegramId();
const sender = new FakeSender();
const e2e = usePaymentsE2e({
  env: {
    MINI_APP_URL: 'https://app.ggpin.test/tg',
    ADMIN_TELEGRAM_IDS: ownerId.toString(),
    OWNER_ALERT_CHAT_ID: OWNER_CHAT,
  },
  overrides: [{ provide: TG_OUTBOX_SENDER, useValue: sender }],
});
const guard = installNetGuard([endpointOf(e2e.env.DATABASE_URL), endpointOf(e2e.env.REDIS_URL)]);
afterAll(() => guard.restore());
const outboxIds = new Set<string>();
const { walletOf, ledgerSum, deliver } = flowKit(e2e, outboxIds);
const owner = flowOwner(e2e, ownerId);
const userIds: string[] = [];
const orderIds = new Set<string>();
const packs = { p50: '', p100: '' };
let worker: FlowWorkerSide | undefined;
let watch: FixedPriceWatchSide | undefined;
let catalog: StarsFlowCatalog | undefined;
let outbox: Queue | undefined;
let fetchSpy: jest.SpyInstance | undefined;
let checksBefore = new Set<string>();

const checkQueue = (): Queue => e2e.app().get<Queue>(getQueueToken(QUEUES.VALIDATE_RECIPIENT));
const cat = (): StarsFlowCatalog => {
  if (catalog === undefined) throw new Error('the catalog is not ready');
  return catalog;
};
const w = (): FlowWorkerSide => {
  if (worker === undefined) throw new Error('the worker side is not booted');
  return worker;
};
const fpw = (): FixedPriceWatchSide => {
  if (watch === undefined) throw new Error('the watch side is not booted');
  return watch;
};

beforeAll(async () => {
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('network access in a dry-run test');
  });
  catalog = await starsFlowCatalog(e2e.env.DATABASE_URL);
  const skus = await e2e.db().sku.findMany({ where: { productId: catalog.productId } });
  packs.p50 = skus.find((s) => s.quantity === 50)?.id ?? '';
  packs.p100 = skus.find((s) => s.quantity === 100)?.id ?? '';
  checksBefore = await queueJobIds(checkQueue());
  worker = await FlowWorkerSide.boot();
  watch = await FixedPriceWatchSide.boot([packs.p50, packs.p100]);
  outbox = new Queue(QUEUES.TG_OUTBOX, { connection: { url: e2e.env.REDIS_URL } });
  await owner.login();
});

const { buyer, catalogOf, quote, refusal, placed, detail, ledgerOf, transfersOf } =
  fixedPriceFlowKit({ e2e, productId: () => cat().productId, userIds, orderIds });

/** A cost row of the Star as the price sync writes it (the newest row is the one priced from). */
const starCost = (costMinor: bigint) =>
  e2e.db().costSnapshot.create({
    data: {
      productId: cat().productId,
      adapter: 'FRAGMENT',
      currency: 'TON',
      basisQuantity: 1,
      costMinor,
      source: 'fixed-price-flow-e2e',
    },
  });

/** The floor of a fixed price for `stars` Stars at `starNano` a Star (the shared money module). */
const floorOf = (stars: number, starNano: bigint = STAR_NANO): bigint =>
  fixedPriceFloorTiyin({
    costTiyin: (BigInt(stars) * starNano * 40_000n) / 10_000_000n, // nanotons x so'm/TON -> tiyin
    minMarginTiyin: 0n,
    costCurrency: 'TON',
    rate: '40000',
  });

describe('fixed pack price (D-87): Telegram Stars through the whole system', () => {
  it('the owner sets 13 000 so‘m on the 50 pack: catalog, quote, PURCHASE and DELIVERED all at that price', async () => {
    const FIXED = 1_300_000n;
    expect(floorOf(50)).toBe(1_200_000n);
    const set = await owner.setFixedPrice(packs.p50, FIXED);
    expect(set.applied).toBe(true);
    const [audit, ...moreAudits] = await owner.audits(packs.p50);
    expect(moreAudits).toEqual([]);
    expect(audit).toMatchObject({
      before: { fixedPriceTiyin: null },
      after: { fixedPriceTiyin: '1300000' },
    });

    const shop = await catalogOf();
    expect(shop.priceOf(packs.p50)).toBe(FIXED.toString());
    expect(shop.priceOf(packs.p100)).toBe('2068000'); // no fixed price: the formula
    expect(shop.detail.unitPriceTiyin).toBe(unitDisplayPrice(FIXED, 50).toString());

    const user = await buyer('uz', 5_000_000n);
    const { shown, row } = await quote(user, { skuId: packs.p50 });
    expect([shown.priceTiyin, shown.totalTiyin]).toEqual([FIXED.toString(), FIXED.toString()]);
    expect(row).toMatchObject({ priceTiyin: FIXED, fxRateId: cat().fxRateId });

    const created = await placed(user, shown.quoteId);
    expect(created).toMatchObject({ status: 'PAID', skuId: packs.p50, quantity: 50 });
    expect(created.totalTiyin).toBe(FIXED.toString());
    expect(await walletOf(user)).toBe((user.funded - FIXED).toString());

    const chainBefore = w().executedOnChain();
    await expect(w().fulfil(created.id)).resolves.toBe('DONE');
    expect(w().executedOnChain() - chainBefore).toBe(1);
    expect(await transfersOf(created.id)).toEqual([50n * STAR_NANO]);
    expect(await detail(user, created.id)).toMatchObject({
      status: 'DELIVERED',
      priceTiyin: FIXED.toString(),
      totalTiyin: FIXED.toString(),
    });
    const [topup] = await ledgerOf(user.id);
    expect(await ledgerOf(user.id)).toEqual([topup, ['PURCHASE', -FIXED, 'ORDER', created.id]]);
    expect(await ledgerSum(user.id)).toBe(user.funded - FIXED);
  });

  it('a typed 75 Stars: the 50 pack’s fixed price × 75 / 50, up to a whole so‘m, charged and delivered', async () => {
    await owner.setFixedPrice(packs.p50, 1_333_300n);
    // 1 333 300 × 75 / 50 = 1 999 950 tiyin -> 20 000 so'm (the formula would be 1 551 000).
    const SCALED = 2_000_000n;
    expect(floorOf(75)).toBeLessThan(SCALED);
    expect((await catalogOf()).priceOf(packs.p50)).toBe('1333300');

    const user = await buyer('ru', 5_000_000n);
    const { shown } = await quote(user, { quantity: 75 });
    expect(shown.priceTiyin).toBe(SCALED.toString());
    expect(shown.priceTiyin).not.toBe(STARS_PRICE.toString());
    const created = await placed(user, shown.quoteId);
    expect(created).toMatchObject({ skuId: null, quantity: 75, totalTiyin: SCALED.toString() });

    await expect(w().fulfil(created.id)).resolves.toBe('DONE');
    expect(await transfersOf(created.id)).toEqual([STARS_COST_NANO]);
    expect((await detail(user, created.id)).status).toBe('DELIVERED');
    const [topup] = await ledgerOf(user.id);
    expect(await ledgerOf(user.id)).toEqual([topup, ['PURCHASE', -SCALED, 'ORDER', created.id]]);
  });

  it('the cost rises after the quote: the order is HELD (PRICE_ABOVE_MAX), nothing is paid out', async () => {
    const PRICE = 1_333_300n;
    const user = await buyer('uz', 5_000_000n);
    const { shown, row } = await quote(user, { skuId: packs.p50 });
    expect(shown.priceTiyin).toBe(PRICE.toString());
    const created = await placed(user, shown.quoteId);

    // Fragment now asks twice the price: the price sync's new cost row and the simulator agree.
    await starCost(2n * STAR_NANO);
    w().script.set(created.id, 'PRICE_UP');
    const chainBefore = w().executedOnChain();
    await expect(w().fulfil(created.id)).resolves.toBe('DONE');

    const order = await e2e.db().order.findUniqueOrThrow({ where: { id: created.id } });
    expect([order.status, order.statusReason]).toEqual(['HELD', 'PRICE_ABOVE_MAX']);
    expect(order.maxCostMinor).toBe(row.maxCostMinor);
    expect(w().executedOnChain()).toBe(chainBefore);
    expect(await transfersOf(created.id)).toEqual([]);
    expect(await e2e.db().fulfillmentAttempt.count({ where: { orderId: created.id } })).toBe(0);
    // The customer's money stays locked in the order: one PURCHASE, no refund, no second debit.
    const [topup] = await ledgerOf(user.id);
    expect(await ledgerOf(user.id)).toEqual([topup, ['PURCHASE', -PRICE, 'ORDER', created.id]]);
    expect(await walletOf(user)).toBe((user.funded - PRICE).toString());

    // At the new cost the same fixed price is below its floor: not sold any more.
    expect(floorOf(50, 2n * STAR_NANO)).toBeGreaterThan(PRICE);
    expect(await refusal(user, { skuId: packs.p50 })).toEqual([503, 'PRICE_UNAVAILABLE']);
    await starCost(STAR_NANO); // back to the simulator's price for the next tests
    expect((await quote(user, { skuId: packs.p50 })).shown.priceTiyin).toBe(PRICE.toString());
  });

  it('a fixed price below the floor: quote 503, catalog null, the watch alerts the owner; raised again: restored', async () => {
    expect(floorOf(100)).toBeGreaterThan(1_500_000n);
    await owner.setFixedPrice(packs.p100, 1_500_000n);
    const shop = await catalogOf();
    expect(shop.priceOf(packs.p100)).toBeNull();
    expect(shop.priceOf(packs.p50)).toBe('1333300');
    const user = await buyer('uz', 5_000_000n);
    expect(await refusal(user, { skuId: packs.p100 })).toEqual([503, 'PRICE_UNAVAILABLE']);
    expect(await refusal(user, { quantity: 120 })).toEqual([503, 'PRICE_UNAVAILABLE']);
    expect((await quote(user, { quantity: 75 })).shown.priceTiyin).toBe('2000000');
    const sku = await e2e.db().sku.findUniqueOrThrow({ where: { id: packs.p100 } });
    expect(sku.isActive).toBe(true); // pricing never switches a pack off

    const now = new Date();
    const below = fpw().jobIdOf('fixedPriceBelowFloor', packs.p100, now);
    expect(await fpw().run(now)).toEqual({ checked: 2, below: 1, restored: 0, unknown: 0 });
    expect(await fpw().jobIds()).toEqual([below]);
    expect([await fpw().marked(packs.p100), await fpw().marked(packs.p50)]).toEqual([true, false]);
    // The worker's alert through the api's notify consumer and tg-outbox to the owner's chat.
    await deliver(below);
    const texts = sender.deliveriesTo(OWNER_CHAT).map((s) => flat(s.job.text));
    const [text, ...more] = texts.filter((t) => t.includes('Telegram Stars · 100 ⭐'));
    expect(more).toEqual([]);
    expect(text).toContain('Narx 15 000');

    await owner.setFixedPrice(packs.p100, 2_300_000n);
    expect((await quote(user, { skuId: packs.p100 })).shown.priceTiyin).toBe('2300000');
    expect((await catalogOf()).priceOf(packs.p100)).toBe('2300000');
    const later = new Date();
    expect(await fpw().run(later)).toMatchObject({ below: 0, restored: 1 });
    const restored = fpw().jobIdOf('fixedPriceRestored', packs.p100, later);
    expect(await fpw().jobIds()).toEqual([below, restored].sort());
    expect(await fpw().marked(packs.p100)).toBe(false);
  });

  it('the owner removes the fixed prices (null): the formula prices the catalog and the quotes again', async () => {
    for (const skuId of [packs.p50, packs.p100]) {
      expect((await owner.setFixedPrice(skuId, null)).applied).toBe(true);
    }
    expect((await owner.audits(packs.p100)).at(-1)).toMatchObject({
      before: { fixedPriceTiyin: '2300000' },
      after: { fixedPriceTiyin: null },
    });
    const shop = await catalogOf('ru');
    expect([shop.priceOf(packs.p50), shop.priceOf(packs.p100)]).toEqual(['1034000', '2068000']);
    expect(shop.detail.unitPriceTiyin).toBe(unitDisplayPrice(1_034_000n, 50).toString());

    const user = await buyer('ru', 5_000_000n);
    expect((await quote(user, { skuId: packs.p50 })).shown.priceTiyin).toBe('1034000');
    expect((await quote(user, { skuId: packs.p100 })).shown.priceTiyin).toBe('2068000');
    const typed = await quote(user, { quantity: 75 });
    expect(typed.shown.priceTiyin).toBe(STARS_PRICE.toString());
    const created = await placed(user, typed.shown.quoteId);
    await expect(w().fulfil(created.id)).resolves.toBe('DONE');
    const [topup] = await ledgerOf(user.id);
    expect(await ledgerOf(user.id)).toEqual([
      topup,
      ['PURCHASE', -STARS_PRICE, 'ORDER', created.id],
    ]);
  });
});
