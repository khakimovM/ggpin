import { translate } from '../../../common/i18n/translate';
import { FulfillmentAlertRenderer, type SkuPriceBook } from '../fulfillment-alert.renderer';
import { ownerAlertFallbackText } from '../owner-alert.fallback';
import { NO_PRICE_BOOK, fakeSources, type FakeSources } from './order-notify.test-fixtures';
import { FLOOR_BOOK, PRICE_REQUESTS, SKU_ROW } from './fulfillment-alert.sku-fixtures';

// D-87 (5): the fixed-price alerts. The job names the pack (`<skuId>_<UTC day>`); the names, the
// fixed price and the floor are read when the text is rendered. Synthetic rows only.
const NOW = new Date('2030-01-01T09:00:00.000Z');
const REF = 'cmsku1_21915';
const BELOW_UZ =
  '🟡 Qatʼiy narx zararga tushdi: Telegram Premium · 3 oylik. Narx 40 000 so‘m, zarar chegarasi 45 264 so‘m. ' +
  'Paket vaqtincha sotilmaydi (katalogda narxsiz turadi). Narxni yangilang yoki qatʼiy narxni olib tashlang.';
const RESTORED_UZ =
  '🟢 Qatʼiy narx yana zarar chegarasini qoplaydi: Telegram Premium · 3 oylik. Paket yana sotuvda.';

function renderer(fake: FakeSources, prices: SkuPriceBook = FLOOR_BOOK): FulfillmentAlertRenderer {
  return new FulfillmentAlertRenderer(fakeSources(fake), { now: () => NOW }, prices);
}

const asked: string[] = [];
const withSku = renderer({
  sku: (id: string) => {
    asked.push(id);
    return Promise.resolve(SKU_ROW);
  },
});

const nfkc = (text: string): string => text.normalize('NFKC');

describe('fixed-price alerts (alerts.fulfillment.fixedPrice*)', () => {
  beforeEach(() => {
    asked.length = 0;
    PRICE_REQUESTS.length = 0;
  });

  it('below the floor: the owner text, money through formatMoney, the pack read from the ref', async () => {
    const text = await withSku.render('fixedPriceBelowFloor', REF);
    expect(nfkc(text)).toBe(nfkc(BELOW_UZ));
    expect(asked).toEqual(['cmsku1']);
    expect(text).not.toContain(REF);
  });

  it('the floor is priced NOW through the price book, with the pack as it is stored', async () => {
    await withSku.render('fixedPriceBelowFloor', REF);
    expect(PRICE_REQUESTS).toEqual([
      {
        product: { id: 'cmproduct1', allowCustomQty: false },
        pricingSku: {
          id: 'cmsku1',
          quantity: 3,
          markupBps: 1_000,
          minMarginTiyin: 100_000n,
          fixedPriceTiyin: 4_000_000n,
          supplierSku: 'code_cmsku1',
        },
        sku: { id: 'cmsku1' },
        quantity: 3,
        now: NOW,
      },
    ]);
  });

  it('restored: the names only, no price read', async () => {
    const text = await withSku.render('fixedPriceRestored', REF);
    expect(text).toBe(RESTORED_UZ);
    expect(PRICE_REQUESTS).toEqual([]);
  });

  it('no fresh cost or FX rate now: the floor is ?, the fixed price stays', async () => {
    const text = nfkc(
      await renderer({ sku: () => Promise.resolve(SKU_ROW) }, NO_PRICE_BOOK).render(
        'fixedPriceBelowFloor',
        REF,
      ),
    );
    expect(text).toContain('Narx 40 000 so‘m, zarar chegarasi ?.');
  });

  it('the fixed price removed since: the price is ?', async () => {
    const row = { ...SKU_ROW, fixedPriceTiyin: null };
    const text = nfkc(
      await renderer({ sku: () => Promise.resolve(row) }).render('fixedPriceBelowFloor', REF),
    );
    expect(text).toContain('Narx ?, zarar chegarasi 45 264 so‘m.');
  });

  it.each(['fixedPriceBelowFloor', 'fixedPriceRestored'] as const)(
    '%s: a pack that is gone prints ? and never the raw ref',
    async (kind) => {
      const text = await renderer({}).render(kind, REF);
      expect(text).toContain('? · ?');
      expect(text).not.toMatch(/\{\w+\}/);
      expect(text).not.toContain('cmsku1');
    },
  );

  it('a catalog name is HTML-escaped', async () => {
    const row = {
      ...SKU_ROW,
      labelUz: '<i>3</i>',
      product: { ...SKU_ROW.product, nameUz: '<b>X</b>' },
    };
    const text = await renderer({ sku: () => Promise.resolve(row) }).render(
      'fixedPriceRestored',
      REF,
    );
    expect(text).toContain('&lt;b&gt;X&lt;/b&gt; · &lt;i&gt;3&lt;/i&gt;');
    expect(text).not.toContain('<b>');
  });

  it('the database-free fallback names nothing it cannot read', () => {
    for (const kind of ['fixedPriceBelowFloor', 'fixedPriceRestored'] as const) {
      const text = ownerAlertFallbackText(kind, REF, NOW);
      expect(text).toContain('? · ?');
      expect(text).not.toMatch(/\{\w+\}/);
    }
  });

  it('snapshot of both texts in both catalogs (the owner reads uz; ru is kept in step)', () => {
    const below = { product: 'Telegram Premium', sku: '3 oylik', price: '40 000', floor: '45 264' };
    const restored = { product: 'Telegram Premium', sku: '3 oylik' };
    expect({
      uz: {
        fixedPriceBelowFloor: translate('uz', 'alerts.fulfillment.fixedPriceBelowFloor', below),
        fixedPriceRestored: translate('uz', 'alerts.fulfillment.fixedPriceRestored', restored),
      },
      ru: {
        fixedPriceBelowFloor: translate('ru', 'alerts.fulfillment.fixedPriceBelowFloor', below),
        fixedPriceRestored: translate('ru', 'alerts.fulfillment.fixedPriceRestored', restored),
      },
    }).toMatchSnapshot();
  });

  it('ru: the owner-approved text word for word', () => {
    const ru = translate('ru', 'alerts.fulfillment.fixedPriceBelowFloor', {
      product: 'Telegram Premium',
      sku: '3 месяца',
      price: '40 000 сум',
      floor: '45 264 сум',
    });
    expect(ru).toBe(
      '🟡 Фиксированная цена ниже порога: Telegram Premium · 3 месяца. Цена 40 000 сум, ' +
        'порог убытка 45 264 сум. Пакет временно не продаётся (в каталоге без цены). Обновите цену или ' +
        'уберите фиксированную.',
    );
    expect(
      translate('ru', 'alerts.fulfillment.fixedPriceRestored', {
        product: 'Telegram Premium',
        sku: '3 месяца',
      }),
    ).toBe(
      '🟢 Фиксированная цена снова выше порога убытка: Telegram Premium · 3 месяца. Пакет снова в продаже.',
    );
  });
});
