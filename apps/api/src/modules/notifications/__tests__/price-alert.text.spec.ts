import { notifyJobId, notifyJobSchema, priceAlertRef } from '@repo/shared';
import { ownerAlertFallbackText } from '../owner-alert.fallback';
import { priceAlertText } from '../price-alert.text';

// K1/K2: the owner's priceSourceRefused alert, rendered from the refId alone.
const HOUR_AT = Date.UTC(2026, 11, 8, 7);

describe('priceSourceRefused owner alert', () => {
  it('prints the scope and the cause of the refId', () => {
    const text = priceAlertText(
      'priceSourceRefused',
      priceAlertRef('TONUSDT', 'DIVERGENCE', HOUR_AT),
    );
    expect(text).toContain('TONUSDT');
    expect(text).toContain('DIVERGENCE');
    expect(text).toContain('fx:set');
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
