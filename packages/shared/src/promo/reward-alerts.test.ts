import { describe, expect, it } from 'vitest';
import { notifyJobSchema, OwnerAlertKindSchema } from '../notify';
import { ownerAlertPriority } from '../notify-fulfillment';
import {
  REWARD_ALERT_KEYS,
  REWARD_ALERT_KINDS,
  REWARD_ALERT_PARAMS,
  parseRewardAlertDay,
} from './reward-alerts';

describe('reward alerts (phase 10 S3)', () => {
  it('every reward alert is an owner alert with a key and params', () => {
    for (const kind of REWARD_ALERT_KINDS) {
      expect(OwnerAlertKindSchema.safeParse(kind).success).toBe(true);
      expect(REWARD_ALERT_KEYS[kind]).toMatch(/^alerts\.rewards\./);
      expect(REWARD_ALERT_PARAMS[kind].length).toBeGreaterThan(0);
    }
  });

  it('the settings alert travels as an OWNER_ALERT job with a day refId, normal priority', () => {
    const job = { kind: 'OWNER_ALERT', alert: 'rewardsSettingsInvalid', refId: '20261130' };
    expect(notifyJobSchema.safeParse(job).success).toBe(true);
    // Queued by the fulfillment role (delivery-reward-effects.ts); not critical from any source.
    expect(ownerAlertPriority('rewardsSettingsInvalid', 'fulfillment')).toBe('normal');
    expect(ownerAlertPriority('rewardsSettingsInvalid', 'api')).toBe('normal');
  });

  it('reads the day of a refId and nothing else', () => {
    expect(parseRewardAlertDay('20261130')).toBe('20261130');
    expect(parseRewardAlertDay('2026113')).toBeNull();
    expect(parseRewardAlertDay('cmorder1abc')).toBeNull();
  });
});
