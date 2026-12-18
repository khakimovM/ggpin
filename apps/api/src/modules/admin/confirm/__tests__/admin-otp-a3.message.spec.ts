import { AdminConfirmationBodySchema } from '@repo/shared';
import { bpsPercent } from '../../../../common/i18n/bps-percent';
import { adminConfirmText } from '../admin-otp.message';

// K15 A-3: the code message of the new actions. A SKU price edit shows every bound price field
// with its new value (money in so‘m); an action whose catalog words are not added yet is named by
// its permission key, escaped, never a failed code issue.
const user = { username: 'ali_test', telegramId: 1234567890n };

describe('adminConfirmText, K15 A-3 actions', () => {
  it('a SKU price edit lists the bound price fields and the removed fixed price', () => {
    const body = AdminConfirmationBodySchema.parse({
      action: 'catalog.skuUpdate',
      targetId: 'cmsku0000000000000000001',
      markupBps: 1600,
      minMarginTiyin: '500000',
      fixedPriceTiyin: null,
    });
    const sku = {
      productUz: 'PUBG <b>UC</b>',
      productRu: 'PUBG ru',
      labelUz: '60 & up',
      labelRu: '60 шт',
    };
    const uz = adminConfirmText('uz', { code: '123456', body, serverFlags: [], subject: { sku } });
    expect(uz).toContain('123456');
    expect(uz).toContain('Ustama: 16%');
    // formatMoney joins with no-break spaces, inside the number and before the unit.
    expect(uz).toMatch(/Minimal marja: 5\s000\sso‘m/u);
    expect(uz).toContain('Qatʼiy narx: —');
    expect(uz).not.toContain('markupBps');
    // The object: product and package, escaped (no raw tag reaches Telegram's HTML).
    expect(uz).toContain('Obyekt: PUBG &lt;b&gt;UC&lt;/b&gt; · 60 &amp; up');
    const ru = adminConfirmText('ru', { code: '123456', body, serverFlags: [], subject: { sku } });
    expect(ru).toContain('Наценка: 16%');
    expect(ru).toContain('PUBG ru · 60 шт');
  });

  it('a new package lists its fields and whether it starts active', () => {
    const body = AdminConfirmationBodySchema.parse({
      action: 'catalog.skuCreate',
      targetId: 'cmproduct00000000000000001',
      labelUz: '75 UC',
      labelRu: '75 UC',
      quantity: 75,
      markupBps: 1525,
      minMarginTiyin: '0',
      isActive: false,
      sort: 1,
    });
    const text = adminConfirmText('uz', { code: '111222', body, serverFlags: [], subject: {} });
    expect(text).toContain('Miqdor: 75');
    expect(text).toContain('Ustama: 15.25%');
    expect(text).toContain('Paket nofaol yaratiladi');
  });

  it('the bulk markup names the product, the percent and how many packages change', () => {
    const body = AdminConfirmationBodySchema.parse({
      action: 'catalog.productMarkup',
      targetId: 'cmproduct00000000000000001',
      markupBps: 1000,
      packages: [
        { id: 'cmsku0000000000000000001', markupBps: 1500 },
        { id: 'cmsku0000000000000000002', markupBps: 1200 },
        { id: 'cmsku0000000000000000003', markupBps: 1000 },
      ],
    });
    const subject = { product: { nameUz: 'PUBG <b>', nameRu: 'PUBG ru' } };
    const uz = adminConfirmText('uz', { code: '123456', body, serverFlags: [], subject });
    expect(uz).toContain('Amal: Mahsulotning barcha paketlariga bitta ustama qo‘yish');
    expect(uz).toContain('Obyekt: PUBG &lt;b&gt;');
    expect(uz).toContain('Ustama: 10%; O‘zgaradigan paketlar: 2 ta');
    const ru = adminConfirmText('ru', { code: '123456', body, serverFlags: [], subject });
    expect(ru).toContain('Наценка: 10%; Изменится пакетов: 2');
    expect(ru).toContain('PUBG ru');
  });

  it('an FX write names the pair, the rate and why it needs the code, in words', () => {
    const asked = { action: 'fx.set', pair: 'TON_USDT', rate: '3.1' };
    const set = {
      code: '123456',
      body: AdminConfirmationBodySchema.parse(asked),
      serverFlags: [
        'TON_USDT: jump from r1',
        'TON_USDT: far from the current rate',
        'TON_UZS: no manual rate in 24 h',
      ],
      subject: { fx: { pair: 'TON_USDT', rate: '3.1' } },
    };
    const uz = adminConfirmText('uz', set);
    expect(uz).toContain('Obyekt: TON/USDT · 3.1');
    expect(uz).toContain(
      'TON/USDT: 24 soatdagi qo‘lda kiritilgan kursdan 10% dan ko‘p farq qiladi',
    );
    expect(uz).toContain('TON/UZS: 24 soatda qo‘lda kiritilgan kurs yo‘q');
    expect(uz).toContain('TON/USDT: joriy kursdan 10% dan ko‘p farq qiladi');
    expect(uz).not.toContain('r1');
    expect(uz).not.toContain('far from');
    expect(adminConfirmText('ru', set)).toContain(
      'TON/USDT: отличается от текущего курса более чем на 10%',
    );
    expect(adminConfirmText('ru', set)).toContain('TON/UZS: за 24 часа нет курса');
    const limit = {
      code: '123456',
      body: AdminConfirmationBodySchema.parse({ action: 'fx.jumpLimit', maxJumpBps: 3000 }),
      serverFlags: ['jump limit from 2000'],
      subject: { fx: { pair: 'TON_USDT', rate: null } },
    };
    expect(adminConfirmText('uz', limit)).toContain('Yangi chegara: 30%; Hozirgi chegara: 20%');
    expect(adminConfirmText('ru', limit)).toContain('Новый предел: 30%; Текущий предел: 20%');
  });

  it.each([
    [0, '0'],
    [1500, '15'],
    [1525, '15.25'],
    [1510, '15.1'],
    [5, '0.05'],
    [10000, '100'],
  ])('bpsPercent(%i) = %s', (bps, percent) => {
    expect(bpsPercent(bps)).toBe(percent);
  });

  it.each(['users.unblock', 'users.unfreeze'] as const)(
    '%s names the user and its action',
    (action) => {
      const body = AdminConfirmationBodySchema.parse({
        action,
        targetId: 'cmuser000000000000000001',
      });
      for (const locale of ['uz', 'ru'] as const) {
        const text = adminConfirmText(locale, {
          code: '654321',
          body,
          serverFlags: [],
          subject: { user },
        });
        expect(text).toContain('654321');
        expect(text).toContain('@ali_test');
        expect(text).not.toContain('1234567890');
        // Either the catalog's words or the bare permission key: never an empty or missing name.
        expect(text).toMatch(/: (users\.un(block|freeze)|\S.*)\n/u);
      }
    },
  );
});
