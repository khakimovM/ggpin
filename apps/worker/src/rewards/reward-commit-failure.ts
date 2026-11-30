import { isGuardRefusal } from '../ton/ton-db-errors';

// Fulfillment review L-2 (phase 10 S3): the delivery rewards are written in the DELIVERED
// transaction, so a reward that cannot be written stops the delivery from committing. Such a
// failure is deterministic (the same rows fail the same way on every retry): the order stays where
// it was (a TON payout goes to NEEDS_REVIEW CONFIRM_TIMEOUT, its transfer kept) and an operator must
// look. Its log line carries one fixed tag so it can be found and alerted on apart from a passing
// database error. Ids and the failure kind only: never an amount, a rate or a message text.

/** The fixed tag at the start of the log line of a reward that blocked a delivery commit. */
export const REWARD_COMMIT_FAILED_TAG = 'REWARD_COMMIT_FAILED';

export type RewardCommitFailure = 'isolation' | 'guard' | 'duplicate';

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value
    ? Reflect.get(value, name)
    : undefined;
}

/** The messages of the error and its causes (a few levels, like ton-db-errors.ts). */
function texts(error: unknown): string {
  const parts: string[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== undefined && current !== null; depth += 1) {
    if (current instanceof Error) parts.push(current.message);
    const model = field(field(current, 'meta'), 'modelName');
    if (typeof model === 'string') parts.push(model);
    current = field(current, 'cause');
  }
  return parts.join('\n');
}

// The reward guards of migration p10_rewards_guard name one of these in every message.
const REWARD_RULE = /OrderReward|REFERRAL_BONUS|cashback/;

/**
 * Which reward rule stopped the delivery commit, or null when the error is something else:
 * - isolation: the daily cap refused a transaction outside READ COMMITTED (@repo/db);
 * - guard: a p10_rewards_guard trigger refused the decision or its entries at COMMIT (GG001);
 * - duplicate: the order already has its decision (unique OrderReward.orderId, P2002).
 */
export function rewardCommitFailure(error: unknown): RewardCommitFailure | null {
  if (error instanceof Error && error.name === 'RewardIsolationError') return 'isolation';
  const text = texts(error);
  if (isGuardRefusal(error) && REWARD_RULE.test(text)) return 'guard';
  if (field(error, 'code') === 'P2002' && text.includes('OrderReward')) return 'duplicate';
  return null;
}

/** The tagged log line of such a failure, for `subject` ("order <id>" or "ton transfer <id>"). */
export function rewardCommitFailedLine(subject: string, kind: RewardCommitFailure): string {
  return `${REWARD_COMMIT_FAILED_TAG} ${subject}: the delivery rewards stopped the commit (${kind})`;
}
