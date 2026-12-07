import { RewardIsolationError } from '@repo/db';
import {
  REWARD_COMMIT_FAILED_TAG,
  rewardCommitFailedLine,
  rewardCommitFailure,
} from '../reward-commit-failure';

// Fulfillment review L-2 (phase 10 S3): which errors are a reward rule that stopped a delivery
// commit, and the tagged, value-free line they are logged with. Synthetic ids and messages only.

function withCode(message: string, code: string, meta?: object): Error {
  return Object.assign(new Error(message), { code, ...(meta === undefined ? {} : { meta }) });
}

describe('rewardCommitFailure', () => {
  it('the cap outside READ COMMITTED is an isolation failure', () => {
    expect(rewardCommitFailure(new RewardIsolationError('cmorder1', 'repeatable read'))).toBe(
      'isolation',
    );
  });

  it.each([
    'Order cmorder1 became DELIVERED without its OrderReward (delivery rewards ...)',
    'Order cmorder1 is DELIVERED but its REFERRAL_BONUS entry does not equal ...',
    'CoinEntry cm1 is a cashback EARN that is not the cashback an OrderReward decided',
  ])('a reward guard at COMMIT (GG001) is a guard failure: %s', (message) => {
    expect(rewardCommitFailure(withCode(message, 'GG001'))).toBe('guard');
    // Prisma wraps the driver error: the code sits on the cause.
    const wrapped = new Error('Transaction failed', { cause: withCode(message, 'GG001') });
    expect(rewardCommitFailure(wrapped)).toBe('guard');
  });

  it('another guard (GG001) is not a reward failure', () => {
    expect(
      rewardCommitFailure(withCode('Order status PAID -> DELIVERED is not allowed', 'GG001')),
    ).toBeNull();
  });

  it('a second decision of the order (P2002 on OrderReward) is a duplicate', () => {
    const error = withCode('Unique constraint failed', 'P2002', { modelName: 'OrderReward' });
    expect(rewardCommitFailure(error)).toBe('duplicate');
    const other = withCode('Unique constraint failed', 'P2002', { modelName: 'LedgerEntry' });
    expect(rewardCommitFailure(other)).toBeNull();
  });

  it('anything else is not a reward failure', () => {
    expect(rewardCommitFailure(new Error('connection reset'))).toBeNull();
    expect(rewardCommitFailure('OrderReward')).toBeNull();
    expect(rewardCommitFailure(null)).toBeNull();
  });

  it('the line starts with the fixed tag and carries ids and the kind only', () => {
    expect(rewardCommitFailedLine('order cmorder1', 'guard')).toBe(
      `${REWARD_COMMIT_FAILED_TAG} order cmorder1: the delivery rewards stopped the commit (guard)`,
    );
  });
});
