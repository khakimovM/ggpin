// Delivery rewards (phase 10). `grantDeliveryRewards` is NOT exported from the package index: only
// applyTransition calls it, so there is one hook for every delivery path. The read side is public.
export { readPromoSettings } from './reward-settings.js';
export { RewardIsolationError, referralCapLockKey } from './delivery-rewards.js';
