import { notifyJobId, notifyJobSchema } from '@repo/shared';
import { ownerAlertFallbackText } from '../owner-alert.fallback';
import { rewardAlertText } from '../reward-alert.text';

// Phase 10 S3: the owner's rewardsSettingsInvalid alert (text drafted, owner approval pending).

describe('rewardsSettingsInvalid owner alert', () => {
  it('prints the Tashkent day of the refId (snapshot)', () => {
    const text = rewardAlertText('rewardsSettingsInvalid', '20261130');
    expect(text).toContain('30.11.2026');
    expect(text).toMatchSnapshot();
  });

  it('a malformed refId prints ? instead of a date', () => {
    expect(rewardAlertText('rewardsSettingsInvalid', 'not-a-day')).toContain('(?)');
  });

  it('the last-attempt fallback is the same full text (no row is read)', () => {
    expect(ownerAlertFallbackText('rewardsSettingsInvalid', '20261130', new Date(0))).toBe(
      rewardAlertText('rewardsSettingsInvalid', '20261130'),
    );
  });

  it('one job per day: the notify id carries the day only', () => {
    const job = notifyJobSchema.parse({
      kind: 'OWNER_ALERT',
      alert: 'rewardsSettingsInvalid',
      refId: '20261130',
    });
    expect(notifyJobId(job)).toBe('alert-rewardsSettingsInvalid-20261130');
  });
});
