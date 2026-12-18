import { describe, expect, it } from 'vitest';
import { PRICE_ALERT_FALLBACK_KEY, priceAlertKey } from './price-alerts';

describe('priceAlertKey', () => {
  it('names the text of the scope group and the cause', () => {
    expect(priceAlertKey('TONUSDT', 'JUMP')).toBe('alerts.price.fx.JUMP');
    expect(priceAlertKey('TONUZS', 'JUMP')).toBe('alerts.price.fx.JUMP');
    expect(priceAlertKey('COST', 'NOFX')).toBe('alerts.price.cost.NOFX');
    expect(priceAlertKey('BUYPIN', 'EMPTY')).toBe('alerts.price.buypin.EMPTY');
  });

  it('a scope and a cause that never go together get the general text', () => {
    expect(priceAlertKey('CLOCK', 'JUMP')).toBe(PRICE_ALERT_FALLBACK_KEY);
  });
});
