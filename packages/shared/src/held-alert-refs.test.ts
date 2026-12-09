import { describe, expect, it } from 'vitest';
import {
  HELD_REASON_LABEL_KEYS,
  heldAlertHourText,
  heldAlertRef,
  parseHeldAlertRef,
  tashkentDayRefText,
  tonDailyLimitAlertRef,
} from './notify-fulfillment';
import { ORDER_STATUS_REASONS } from './orders/order-status-reason';

// K6 (S6 audit M-1 (a)): the grouped `held` / `tonDailyLimit` owner-alert refIds.
const AT = Date.UTC(2030, 0, 1, 9, 30); // 14:30 in Tashkent, hour 525969 since the epoch

describe('grouped hold alert refs (K6)', () => {
  it('held = <reason>_<hour of the hold>; the same reason and hour is one id', () => {
    expect(heldAlertRef('PRICE_ABOVE_MAX', AT)).toBe('PRICE_ABOVE_MAX_525969');
    expect(heldAlertRef('PRICE_ABOVE_MAX', AT + 29 * 60_000)).toBe('PRICE_ABOVE_MAX_525969');
    expect(heldAlertRef('PRICE_ABOVE_MAX', AT + 30 * 60_000)).toBe('PRICE_ABOVE_MAX_525970');
    expect(heldAlertRef('NO_ADAPTER', AT)).toBe('NO_ADAPTER_525969');
  });

  it('parses back the six HELD reasons only (SA K6-L1), and nothing else', () => {
    const heldReasons = Object.keys(HELD_REASON_LABEL_KEYS);
    expect(heldReasons).toHaveLength(6);
    for (const reason of ORDER_STATUS_REASONS) {
      const parsed = parseHeldAlertRef(heldAlertRef(reason, AT));
      expect(parsed).toEqual(heldReasons.includes(reason) ? { reason, hour: 525969 } : null);
    }
    for (const bad of ['EVIL_525969', 'NO_ADAPTER', 'NO_ADAPTER_x', 'cmorder1_cmattempt1', '']) {
      expect(parseHeldAlertRef(bad)).toBeNull();
    }
  });

  it('tonDailyLimit = the Tashkent calendar day of the hold (UTC+5)', () => {
    expect(tonDailyLimitAlertRef(AT)).toBe('20300101');
    expect(tonDailyLimitAlertRef(Date.UTC(2030, 0, 1, 18, 59, 59))).toBe('20300101');
    expect(tonDailyLimitAlertRef(Date.UTC(2030, 0, 1, 19, 0, 0))).toBe('20300102');
  });

  it('prints the hour and the day as the owner reads them, in Tashkent time', () => {
    expect(heldAlertHourText(525969)).toBe('01.01.2030 14:00');
    expect(heldAlertHourText(Math.floor(Date.UTC(2030, 0, 1, 19) / 3_600_000))).toBe(
      '02.01.2030 00:00',
    );
    expect(tashkentDayRefText('20300102')).toBe('02.01.2030');
    expect(tashkentDayRefText('2030010')).toBeNull();
  });
});
