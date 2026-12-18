import {
  PRICE_ALERT_CAUSES,
  PRICE_ALERT_SCOPES,
  notifyJobId,
  notifyJobSchema,
  priceAlertRef,
  type PriceAlertCause,
  type PriceAlertScope,
} from '@repo/shared';
import { ownerAlertFallbackText } from '../owner-alert.fallback';
import { priceAlertText } from '../price-alert.text';

// K1/K2: the owner's priceSourceRefused alert, rendered from the refId alone: what happened, what
// stops, what to do.
const HOUR_AT = Date.UTC(2026, 11, 8, 7);
const textOf = (scope: PriceAlertScope, cause: PriceAlertCause) =>
  priceAlertText('priceSourceRefused', priceAlertRef(scope, cause, HOUR_AT));
const CONFIRM = 'admin panel → Narx va sozlamalar → Kursni tasdiqlash';

describe('priceSourceRefused owner alert', () => {
  it('a TON jump: the move, the deadline, what stops and where to confirm', () => {
    const text = textOf('TONUSDT', 'JUMP');
    expect(text).toContain('TON/USDT kursi 24 soatda belgilangan chegaradan ko‘p o‘zgardi');
    expect(text).toContain('30 daqiqa ichida o‘chadi: Telegram Stars va Premium narxlari');
    expect(text).toContain(`${CONFIRM} (TON/USDT)`);
  });

  it('no jump text names a percent: the owner can change the limit in the panel', () => {
    for (const scope of ['TONUSDT', 'TONUZS', 'USDTUZS', 'COST', 'BUYPIN'] as const) {
      expect(textOf(scope, 'JUMP')).not.toMatch(/[%{]/);
    }
  });

  it('USDT/UZS stops every price; the derived TON/UZS is confirmed through TON/USDT', () => {
    expect(textOf('USDTUZS', 'DOWNSIDE')).toContain('hamma narxlar');
    expect(textOf('USDTUZS', 'DOWNSIDE')).toContain(`${CONFIRM} (USDT/UZS)`);
    expect(textOf('TONUZS', 'JUMP')).toContain('TON/UZS kursi');
    expect(textOf('TONUZS', 'JUMP')).toContain(`${CONFIRM} (TON/USDT)`);
  });

  it('NOFX: the prices are off NOW', () => {
    expect(textOf('COST', 'NOFX')).toContain('Narxlar HOZIR o‘chiq, sotuv to‘xtagan');
  });

  it.each([
    ['TONUSDT', 'SOURCE', 'javob bermayapti'],
    ['TONUSDT', 'DIVERGENCE', 'ikki manbada'],
    ['TONUSDT', 'BOUNDS', 'chegaradan chiqdi'],
    ['TONUSDT', 'NOREF', 'HOZIR o‘chiq'],
    ['CLOCK', 'SKEW', 'Server soati'],
    ['COST', 'BOUNDS', 'tannarxi'],
    ['COST', 'JUMP', 'tannarxi'],
    ['BUYPIN', 'BOUNDS', 'O‘sha paket'],
    ['BUYPIN', 'JUMP', 'O‘sha paket'],
    ['BUYPIN', 'EMPTY', 'Bu o‘yin paketlari'],
  ] as const)('%s %s says it in plain words', (scope, cause, part) => {
    const text = textOf(scope, cause);
    expect(text).toContain(part);
    expect(text).not.toContain(cause);
    expect(text).not.toContain('runbook');
  });

  it('every scope and cause a job may carry renders, with no placeholder left', () => {
    for (const scope of PRICE_ALERT_SCOPES) {
      for (const cause of PRICE_ALERT_CAUSES) expect(textOf(scope, cause)).not.toMatch(/[{}]/);
    }
  });

  it('a malformed refId prints ? for both', () => {
    const text = priceAlertText('priceSourceRefused', 'TONUSDT_NOPE_1');
    expect(text).toContain('?');
    expect(text).not.toContain('NOPE');
  });

  it('the last-attempt fallback is the same full text (no row is read)', () => {
    const ref = priceAlertRef('COST', 'NOFX', HOUR_AT);
    expect(ownerAlertFallbackText('priceSourceRefused', ref, new Date(0))).toBe(
      priceAlertText('priceSourceRefused', ref),
    );
  });

  it('one job per scope, cause and hour', () => {
    const job = (at: number) =>
      notifyJobSchema.parse({
        kind: 'OWNER_ALERT',
        alert: 'priceSourceRefused',
        refId: priceAlertRef('USDTUZS', 'SOURCE', at),
      });
    expect(notifyJobId(job(HOUR_AT))).toBe(notifyJobId(job(HOUR_AT + 3_599_999)));
    expect(notifyJobId(job(HOUR_AT))).not.toBe(notifyJobId(job(HOUR_AT + 3_600_000)));
  });
});
