import { describe, expect, it } from 'vitest';
import { CRITICAL_OWNER_ALERTS, ownerAlertPriority } from '../notify-fulfillment';
import {
  BOUNCE_UNVERIFIED_ALERT_AFTER_MS,
  FULFILLMENT_ALERT_KINDS,
  bounceUnverifiedAlertRef,
  parseBounceUnverifiedRef,
} from './fulfillment-alerts';

// K4 review finding 2: the S12 bounce check's owner alerts. A witness that contradicts a recorded
// bounce is CRITICAL at once; a bounce that stays unverified is grouped per hour of the look.

describe('bounce witness alerts (K4 review 2)', () => {
  it('has both keys; only the contradiction is critical', () => {
    expect(FULFILLMENT_ALERT_KINDS).toContain('tonBounceWitnessDisagrees');
    expect(FULFILLMENT_ALERT_KINDS).toContain('tonBounceUnverified');
    expect(CRITICAL_OWNER_ALERTS).toContain('tonBounceWitnessDisagrees');
    expect(CRITICAL_OWNER_ALERTS).not.toContain('tonBounceUnverified');
    expect(ownerAlertPriority('tonBounceWitnessDisagrees', 'fulfillment')).toBe('workerCritical');
    expect(ownerAlertPriority('tonBounceUnverified', 'fulfillment')).toBe('normal');
  });

  it('waits 6 hours before the grouped alert', () => {
    expect(BOUNCE_UNVERIFIED_ALERT_AFTER_MS).toBe(6 * 3_600_000);
  });

  it('groups by the hour since the epoch and reads it back', () => {
    const at = Date.UTC(2030, 0, 1, 9, 0, 0);
    expect(bounceUnverifiedAlertRef(at)).toBe('525969');
    expect(bounceUnverifiedAlertRef(at + 3_599_999)).toBe('525969');
    expect(bounceUnverifiedAlertRef(at + 3_600_000)).toBe('525970');
    expect(parseBounceUnverifiedRef('525969')).toBe(525969);
    for (const bad of ['', 'x1', '-1', '12345678901', '525969_x']) {
      expect(parseBounceUnverifiedRef(bad)).toBeNull();
    }
  });
});
