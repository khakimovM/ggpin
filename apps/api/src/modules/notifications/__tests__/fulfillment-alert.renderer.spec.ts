import ru from '@repo/i18n/ru.json';
import uz from '@repo/i18n/uz.json';
import {
  FULFILLMENT_ALERT_KINDS,
  FULFILLMENT_ALERT_PARAMS,
  SUPPLIER_DOWN_CAUSES,
  type FulfillmentAlertKind,
} from '@repo/shared';
import { translate } from '../../../common/i18n/translate';
import { FulfillmentAlertRenderer, type SkuPriceBook } from '../fulfillment-alert.renderer';
import { fakeSources, orderRow, type FakeSources } from './order-notify.test-fixtures';
import { FLOOR_BOOK, SKU_ROW } from './fulfillment-alert.sku-fixtures';

// Synthetic rows only: a made-up wallet address and transfer, the order fixture of the order spec.
const NOW = new Date('2030-01-01T09:00:00.000Z');
const TO_HEX = 'f'.repeat(8) + '0123456789abcdef'.repeat(3) + 'deadbeef';
const WALLET_HEX = 'a'.repeat(8) + '0123456789abcdef'.repeat(3) + 'cafebabe';
const TRANSFER = {
  id: 'cmtransfer1',
  seqno: 42,
  amountNanoTon: 1_500_000_000n,
  toAddress: `0:${TO_HEX}`,
  attempt: { order: { id: 'cmorder1', number: 1042, status: 'REFUNDED' } },
};
const SNAPSHOT = { id: 'cmsnap1', address: `0:${WALLET_HEX}`, nanoTon: 250_000_000n };

const REF: Readonly<Record<FulfillmentAlertKind, string>> = {
  needsReview: 'cmorder1',
  // K6: 2030-01-01 09:00 UTC is hour 525969 since the epoch (14:00 in Tashkent).
  held: 'LIMIT_DAILY_525969',
  heldExpiredRefunded: 'cmorder1',
  reviewResolved: 'cmorder1',
  fragmentSessionDead: 'h1',
  fragmentSessionRestored: 'h1',
  fragmentAdapterDown: 'h1',
  tonLowBalance: 'cmsnap1',
  tonDailyLimit: '20300101',
  tonSeqnoUnmatched: 'cmtransfer1',
  tonConsumedUnmatched: 'cmtransfer1',
  tonBounced: 'cmtransfer1',
  tonWalletBlocked: 'cmtransfer1',
  tonWalletCompromised: 'cmtransfer1',
  tonWitnessConflict: 'cmtransfer1',
  tonBounceWitnessDisagrees: 'cmtransfer1',
  // K4 review 2: the hour of the look (2030-01-01 09:00 UTC, 14:00 in Tashkent).
  tonBounceUnverified: '525969',
  queueStuck: `cmorder1_${String(NOW.getTime() - 6 * 60_000)}`,
  workerDown: String(NOW.getTime() - 7 * 60_000),
  bankfeedDown: String(NOW.getTime() - 3 * 60_000),
  orderNoPurchase: 'cmorder1',
  reconcileGuardRefused: 'cmorder1_review',
  tonLateConfirmed: 'cmtransfer1',
  fragmentConfirmFailed: 'cmorder1',
  fixedPriceBelowFloor: 'cmsku1_21915',
  fixedPriceRestored: 'cmsku1_21915',
  supplierAdapterDown: 'BUYPIN_VALIDATION_525969',
  supplierLowBalance: 'BUYPIN_525969',
  supplierTariffExpiring: 'BUYPIN_RESELLER_21915',
  supplierOrderRefunded: 'cmorder1',
  supplierRefundLimit: 'cmorder1',
};

function renderer(fake: FakeSources, prices: SkuPriceBook = FLOOR_BOOK): FulfillmentAlertRenderer {
  return new FulfillmentAlertRenderer(fakeSources(fake), { now: () => NOW }, prices);
}

const full = renderer({
  order: () => Promise.resolve(orderRow({ status: 'HELD', statusReason: 'LIMIT_DAILY' })),
  orderRefund: () => Promise.resolve({ amountTiyin: 5_000_000n }),
  tonTransfer: () => Promise.resolve(TRANSFER),
  walletSnapshot: () => Promise.resolve(SNAPSHOT),
  sku: () => Promise.resolve(SKU_ROW),
  // K6: the live number of orders HELD for the reason (never 0 here, so the snapshot shows it).
  heldCount: () => Promise.resolve(4),
});

function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1] ?? ''))].sort();
}

describe('fulfillment alert texts (alerts.fulfillment.*)', () => {
  it.each([
    ['uz', uz],
    ['ru', ru],
  ] as const)('%s: one text per alert kind, with exactly the declared placeholders', (_l, cat) => {
    const texts: Record<string, unknown> = cat.alerts.fulfillment;
    const kinds = Object.keys(texts).filter((k) => k !== 'heldReason');
    expect(kinds.sort()).toEqual([...FULFILLMENT_ALERT_KINDS].sort());
    for (const kind of FULFILLMENT_ALERT_KINDS) {
      const text = texts[kind];
      expect(typeof text).toBe('string');
      expect({ kind, names: placeholders(String(text)) }).toEqual({
        kind,
        names: [...FULFILLMENT_ALERT_PARAMS[kind]].sort(),
      });
      // The bot renders {name} only: no ICU plural/select in an alert.
      expect(String(text)).not.toMatch(/\{\s*\w+\s*,/);
    }
  });

  it('renders every kind (uz, synthetic rows)', async () => {
    const out: Record<string, string> = {};
    for (const kind of FULFILLMENT_ALERT_KINDS) {
      out[kind] = (await full.render(kind, REF[kind])).normalize('NFKC');
    }
    expect(out).toMatchSnapshot();
  });

  it('never prints a full wallet address, only the shortened form', async () => {
    for (const kind of FULFILLMENT_ALERT_KINDS) {
      const text = await full.render(kind, REF[kind]);
      expect(text).not.toContain(TO_HEX);
      expect(text).not.toContain(WALLET_HEX);
    }
    expect(await full.render('tonBounced', 'cmtransfer1')).toContain('0:ffff…beef');
    expect(await full.render('tonLowBalance', 'cmsnap1')).toContain('0:aaaa…babe');
  });

  it('K6 held: grouped per reason and hour; the reason a label, the live count of HELD orders', async () => {
    const counted: string[] = [];
    const r = renderer({
      heldCount: (reason) => {
        counted.push(reason);
        return Promise.resolve(3);
      },
    });
    const text = await r.render('held', 'LIMIT_DAILY_525969');
    // A hold of a game order is a supplier's limit, not the TON wallet's (D-108).
    expect(text).toContain('kunlik to‘lov limiti');
    expect(text).not.toContain('LIMIT_DAILY');
    expect(text).toContain('01.01.2030 14:00');
    expect(text).toContain('HELD: 3 ta');
    expect(text).toContain('tekshiruv navbatida');
    const daily = await r.render('tonDailyLimit', '20300101');
    expect(daily).toContain('(01.01.2030)');
    expect(daily).toContain('HELD: 3 ta');
    expect(counted).toEqual(['LIMIT_DAILY', 'LIMIT_DAILY']);
  });

  it('K6: a grouped ref of another shape reads no count and prints ?', async () => {
    const heldCount = jest.fn(() => Promise.resolve(3));
    const r = renderer({ heldCount });
    for (const [kind, ref] of [
      ['held', 'cmorder1_cmattempt1'],
      ['tonDailyLimit', 'cmorder1'],
    ] as const) {
      const text = await r.render(kind, ref);
      expect(text).toContain('?');
      expect(text).not.toMatch(/\{\w+\}/);
    }
    expect(heldCount).not.toHaveBeenCalled();
  });

  it('a product name from the catalog is HTML-escaped', async () => {
    const r = renderer({
      order: () =>
        Promise.resolve(orderRow({ product: { nameUz: '<b>X</b>', nameRu: '<b>X</b>' } })),
    });
    const text = await r.render('needsReview', 'cmorder1');
    expect(text).toContain('&lt;b&gt;X&lt;/b&gt;');
    expect(text).not.toContain('<b>');
  });

  it.each(FULFILLMENT_ALERT_KINDS)(
    '%s still renders when its row is gone (? in the gaps)',
    async (kind) => {
      const text = await renderer({}).render(kind, REF[kind]);
      expect(text).not.toMatch(/\{\w+\}/);
    },
  );

  it('heldExpiredRefunded: the amount is the REFUND entry; none found prints ? (review m3)', async () => {
    const refunded = await full.render('heldExpiredRefunded', 'cmorder1');
    expect(refunded.normalize('NFKC')).toContain('50 000 so‘m');
    const noEntry = renderer({ order: () => Promise.resolve(orderRow({ status: 'REFUNDED' })) });
    const text = await noEntry.render('heldExpiredRefunded', 'cmorder1');
    expect(text).not.toContain('so‘m');
    expect(text).toContain('?');
  });

  it('queueStuck: the order # from the job ref, the 5-minute promise from the constant', async () => {
    const text = await full.render('queueStuck', REF.queueStuck);
    expect(text).toContain('5 daqiqadan');
    expect(text).toContain('#1042');
    expect(text).toContain('Buyurtma: cmorder1');
    expect(text).not.toContain(String(NOW.getTime() - 6 * 60_000));
    expect(await renderer({}).render('queueStuck', 'job_1')).toContain('#?');
  });

  it('workerDown counts the minutes since the last sighting; a bad ref prints ?', async () => {
    expect(await full.render('workerDown', REF.workerDown)).toContain(' 7 daqiqadan');
    expect(await full.render('workerDown', 'bad')).toContain(' ? daqiqadan');
  });

  // D-76 (4): the owner-approved text, word for word (o‘ with U+2018), in both catalogs.
  it('bankfeedDown: the approved uz text with the minutes since the last sighting', async () => {
    expect(await full.render('bankfeedDown', REF.bankfeedDown)).toBe(
      '🔴 Bank xabarlari konteyneri 3 daqiqadan beri javob bermayapti (heartbeat yo‘q). ' +
        'P2P to‘ldirishlar avtomatik tasdiqlanmaydi, yangi so‘rovlar to‘xtatildi.',
    );
    expect(await full.render('bankfeedDown', 'bad')).toContain(' ? daqiqadan');
    expect(translate('ru', 'alerts.fulfillment.bankfeedDown', { minutes: 3 })).toBe(
      '🔴 Контейнер банковских уведомлений не отвечает 3 мин. (нет heartbeat). ' +
        'P2P-пополнения не подтверждаются автоматически, новые заявки остановлены.',
    );
  });

  describe('phase 5 S9 alerts (D-64 (6), (7))', () => {
    it('supplierOrderRefunded: what the customer got back; supplierRefundLimit: nothing yet', async () => {
      const refunded = (await full.render('supplierOrderRefunded', 'cmorder1')).normalize('NFKC');
      expect(refunded).toContain('#1042');
      expect(refunded).toContain('50 000');
      const capped = (await full.render('supplierRefundLimit', 'cmorder1')).normalize('NFKC');
      expect(capped).toContain('#1042');
      expect(capped).toContain('hali pul qaytarilmadi');
      expect(capped).toContain('cmorder1');
    });

    it('a game supplier that is down says why; a low balance may also be about one order', async () => {
      for (const cause of SUPPLIER_DOWN_CAUSES) {
        const text = await full.render('supplierAdapterDown', `BUYPIN_${cause}_525969`);
        expect(text).toMatch(/^🔴 BuyPin ishlamayapti: .{5,}\. Uning/u);
        expect(text).not.toContain(cause);
      }
      expect(await full.render('supplierAdapterDown', 'BUYPIN_PURCHASE_525969')).toContain(
        'xaridlar ketma-ket rad etilyapti',
      );
      const low = await full.render('supplierLowBalance', 'BUYPIN_525969');
      expect(low).toContain('kutayotgan buyurtma narxidan past');
    });

    it('orderNoPurchase: the order #, product and id of the order with no PURCHASE entry', async () => {
      const text = (await full.render('orderNoPurchase', 'cmorder1')).normalize('NFKC');
      expect(text).toContain('#1042 buyurtmaning to‘lov (PURCHASE) yozuvi topilmadi');
      expect(text).toContain('Telegram Stars × 500');
      expect(text).toMatch(/Buyurtma: cmorder1$/);
    });

    it('reconcileGuardRefused: the order and its status from `<orderId>_<suffix>`', async () => {
      const text = await full.render('reconcileGuardRefused', 'cmorder1_review');
      expect(text).toContain('reconcile #1042 buyurtmani yozolmadi');
      expect(text).toContain('(holat: HELD)');
      expect(text).toMatch(/Buyurtma: cmorder1$/);
      expect(text).not.toContain('cmorder1_review');
    });

    it('tonLateConfirmed: the transfer (shortened address) and its order status', async () => {
      const text = (await full.render('tonLateConfirmed', 'cmtransfer1')).normalize('NFKC');
      expect(text).toContain('#1042 buyurtmaning «yuborilmagan»');
      expect(text).toContain('(seqno 42, 1.5 TON → 0:ffff...beef)');
      expect(text).toContain('Buyurtma holati: REFUNDED.');
      expect(text).toMatch(/Transfer: cmtransfer1$/);
      expect(text).not.toContain(TO_HEX);
    });

    it('tonSeqnoUnmatched: the order # and the TON amount of the transfer (CR m9)', async () => {
      const text = (await full.render('tonSeqnoUnmatched', 'cmtransfer1')).normalize('NFKC');
      expect(text).toContain('seqno 42 raqami');
      expect(text).toContain('(#1042 buyurtma, 1.5 TON)');
      expect(text).toMatch(/Transfer: cmtransfer1$/);
    });

    it('tonConsumedUnmatched with an hourly episode (S9 I-2): the transfer is read back from the ref', async () => {
      const asked: string[] = [];
      const reminder = renderer({
        // FakeSources types the source without its argument: the id is read from the call.
        tonTransfer: (...args: unknown[]) => {
          asked.push(String(args[0]));
          return Promise.resolve(TRANSFER);
        },
      });
      const text = (
        await reminder.render('tonConsumedUnmatched', 'cmtransfer1_cu_493001')
      ).normalize('NFKC');
      expect(asked).toEqual(['cmtransfer1']);
      expect(text).toContain('#1042');
      expect(text).toMatch(/cmtransfer1$/);
      expect(text).not.toContain('_cu_');
    });

    it('a transfer without an order prints ? for the order # and status, keeps the rest', async () => {
      const orphan = renderer({
        tonTransfer: () => Promise.resolve({ ...TRANSFER, attempt: null }),
      });
      const seqno = (await orphan.render('tonSeqnoUnmatched', 'cmtransfer1')).normalize('NFKC');
      expect(seqno).toContain('(#? buyurtma, 1.5 TON)');
      const late = await orphan.render('tonLateConfirmed', 'cmtransfer1');
      expect(late).toContain('#? buyurtmaning');
      expect(late).toContain('Buyurtma holati: ?.');
    });

    it.each([
      ['orderNoPurchase', 'cmorder1', '#? buyurtmaning'],
      ['reconcileGuardRefused', 'cmorder1_review', '(holat: ?)'],
      ['tonLateConfirmed', 'cmtransfer1', '(seqno ?, ? → ?)'],
      ['tonSeqnoUnmatched', 'cmtransfer1', 'seqno ? raqami'],
    ] as const)('%s: row not found prints ?, the ref stays', async (kind, ref, gap) => {
      const text = await renderer({}).render(kind, ref);
      expect(text).toContain(gap);
      expect(text).toContain(ref === 'cmorder1_review' ? 'Buyurtma: cmorder1' : ref);
    });
  });

  describe('phase 5 S8 stage 2 (owner 2026-12-02)', () => {
    it('fragmentConfirmFailed: the owner text with the order #', async () => {
      const text = await full.render('fragmentConfirmFailed', 'cmorder1');
      expect(text).toBe(
        '⚠️ Fragment to‘lov tasdig‘ini (confirmReq) qabul qilmadi. Buyurtma #1042 zanjirda to‘langan va DELIVERED; Fragmentʼda yetkazilganini qo‘lda tekshiring.',
      );
    });

    it('fragmentConfirmFailed: an order that cannot be read prints #?', async () => {
      const text = await renderer({}).render('fragmentConfirmFailed', 'cmorder1');
      expect(text).toContain('Buyurtma #? zanjirda');
    });

    it('fragmentAdapterDown: the general text (an unknown answer or a configuration error)', async () => {
      await expect(full.render('fragmentAdapterDown', 'CONFIG_21915')).resolves.toBe(
        '🔴 Fragment adapteri o‘chirildi (nomaʼlum javob yoki sozlama xatosi). Yangi Stars buyurtmalari to‘xtatildi, tuzatish kerak.',
      );
    });
  });
});
