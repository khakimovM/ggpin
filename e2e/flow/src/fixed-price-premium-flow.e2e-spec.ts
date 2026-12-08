import { getQueueToken } from '@nestjs/bullmq';
import { QUEUES, fixedPriceFloorTiyin, walletCacheKey } from '@repo/shared';
import { Queue } from 'bullmq';
import {
  queueJobIds,
  removeJobsAddedSince,
} from '../../../apps/api/src/infra/queue/__tests__/queue-jobs-cleanup';
import { orderCreateLimitKey } from '../../../apps/api/src/modules/orders/orders.service';
import { usePaymentsE2e } from '../../../apps/api/src/modules/payments/__tests__/payments-e2e.helpers';
import { quoteLimitKey } from '../../../apps/api/src/modules/quotes/quotes.service';
import { recipientCheckLimitKey } from '../../../apps/api/src/modules/recipients/recipients.service';
import { flowOwner, ownerTelegramId } from './fixed-price-flow.admin';
import { fixedPriceFlowKit } from './fixed-price-flow.kit';
import { FlowWorkerSide } from './flow-worker-side';
import {
  PREMIUM_3M_NANO,
  premiumFlowCatalog,
  type PremiumFlowCatalog,
} from './premium-flow.fixtures';

// D-87 (S7): a fixed price on the Telegram Premium 3-month pack through the whole system, dry run
// only. The owner sets it with the real admin login and PATCH /admin/skus/:id -> the public
// catalog shows it -> the quote locks it -> the order charges it (one PURCHASE) -> the worker's
// real processor (Fragment simulator + in-memory TON chain) delivers. The `telegram-premium` row
// is shared (the simulator knows Premium by its exact slug): premiumFlowCatalog holds its suite
// lock, and the fixed price is always removed again in afterAll, through the admin route, with a
// direct write as the fallback. 3 months cost 3.75 TON × 40 000 = 15 000 000 tiyin; the formula
// (markup 10 %) is 16 500 000; the fixed price here is 16 800 000 (168 000 so'm), above the
// fixed-price floor (15 000 000 + 0.05 TON fee 200 000 + minimum margin) / 0.95 = 16 000 000.
// Declared BEFORE usePaymentsE2e: its afterAll closes the app; this cleanup still needs it.
afterAll(async () => {
  try {
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy?.mockRestore();
    if (catalog !== undefined) {
      await owner
        .setFixedPrice(catalog.sku3, null)
        .catch(() =>
          e2e
            .db()
            .sku.update({ where: { id: catalog?.sku3 ?? '' }, data: { fixedPriceTiyin: null } }),
        );
    }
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
  } finally {
    await catalog?.restore();
  }
});

const ownerId = ownerTelegramId();
const e2e = usePaymentsE2e({
  env: { MINI_APP_URL: 'https://app.ggpin.test/tg', ADMIN_TELEGRAM_IDS: ownerId.toString() },
});
const owner = flowOwner(e2e, ownerId);
const userIds: string[] = [];
const orderIds = new Set<string>();
const FIXED = 16_800_000n;
let worker: FlowWorkerSide | undefined;
let catalog: PremiumFlowCatalog | undefined;
let fetchSpy: jest.SpyInstance | undefined;
let checksBefore = new Set<string>();

const checkQueue = (): Queue => e2e.app().get<Queue>(getQueueToken(QUEUES.VALIDATE_RECIPIENT));
const cat = (): PremiumFlowCatalog => {
  if (catalog === undefined) throw new Error('the catalog is not ready');
  return catalog;
};
const w = (): FlowWorkerSide => {
  if (worker === undefined) throw new Error('the worker side is not booted');
  return worker;
};

beforeAll(async () => {
  fetchSpy = jest.spyOn(globalThis, 'fetch').mockImplementation(() => {
    throw new Error('network access in a dry-run test');
  });
  catalog = await premiumFlowCatalog(e2e.env.DATABASE_URL);
  const sku = await e2e.db().sku.findUniqueOrThrow({ where: { id: catalog.sku3 } });
  // The fixed price must clear cost + minimum margin, or the case would test the 503 instead.
  const floor = fixedPriceFloorTiyin({
    costTiyin: 15_000_000n,
    minMarginTiyin: sku.minMarginTiyin,
    costCurrency: 'TON',
    rate: '40000',
  });
  if (sku.fixedPriceTiyin !== null || floor > FIXED) {
    throw new Error('the 3-month Premium pack is not in the shape this suite needs');
  }
  checksBefore = await queueJobIds(checkQueue());
  worker = await FlowWorkerSide.boot();
  await owner.login();
});

const { buyer, catalogOf, quote, placed, detail, ledgerOf, transfersOf } = fixedPriceFlowKit({
  e2e,
  productId: () => cat().productId,
  userIds,
  orderIds,
});

describe('fixed pack price (D-87): Telegram Premium 3 months through the whole system', () => {
  it.each(['uz', 'ru'] as const)(
    '%s: the owner’s 168 000 so‘m is shown, quoted, charged and the order DELIVERED',
    async (locale) => {
      const set = await owner.setFixedPrice(cat().sku3, FIXED);
      expect(set.applied).toBe(locale === 'uz'); // the second run sets the same value: a no-op
      const shop = await catalogOf(locale);
      expect(shop.priceOf(cat().sku3)).toBe(FIXED.toString());

      const user = await buyer(locale, 20_000_000n);
      const { shown, row } = await quote(user, { skuId: cat().sku3 });
      expect([shown.priceTiyin, shown.totalTiyin]).toEqual([FIXED.toString(), FIXED.toString()]);
      expect(row.priceTiyin).toBe(FIXED);

      const created = await placed(user, shown.quoteId);
      expect(created).toMatchObject({ status: 'PAID', skuId: cat().sku3, quantity: 3 });
      expect(created.totalTiyin).toBe(FIXED.toString());
      const chainBefore = w().executedOnChain();
      await expect(w().fulfil(created.id)).resolves.toBe('DONE');
      expect(w().executedOnChain() - chainBefore).toBe(1);
      expect(await transfersOf(created.id)).toEqual([PREMIUM_3M_NANO]);
      expect(await detail(user, created.id)).toMatchObject({
        status: 'DELIVERED',
        priceTiyin: FIXED.toString(),
        totalTiyin: FIXED.toString(),
      });
      const [topup] = await ledgerOf(user.id);
      expect(await ledgerOf(user.id)).toEqual([topup, ['PURCHASE', -FIXED, 'ORDER', created.id]]);
    },
  );

  it('removed (null): the 3-month pack is priced by the formula again (16 500 000)', async () => {
    expect((await owner.setFixedPrice(cat().sku3, null)).applied).toBe(true);
    expect((await catalogOf()).priceOf(cat().sku3)).toBe('16500000');
    const user = await buyer('uz', 20_000_000n);
    expect((await quote(user, { skuId: cat().sku3 })).shown.priceTiyin).toBe('16500000');
  });
});
