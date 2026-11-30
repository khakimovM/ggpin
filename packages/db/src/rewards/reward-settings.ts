// The promo rates a delivery applies (phase 10 S3, plan 3.1, Q14): the four Setting rows, read
// INSIDE the delivery's transaction, so a rate the owner changes applies from the next delivery on
// and the decision row (OrderReward) snapshots exactly what was applied.
import { PROMO_SETTING_KEYS, parsePromoSettings, type PromoSettings } from '@repo/shared';
import { assertInTransaction, type Tx } from '../ledger/ledger.js';

const KEYS: readonly string[] = Object.values(PROMO_SETTING_KEYS);

/**
 * The parsed settings, or null when a row is missing or any value fails PromoSettingsSchema. A
 * broken value is never "fixed up" with a default: the caller grants nothing and alerts the owner
 * (`SETTINGS_INVALID`), because a guessed rate could pay out money nobody decided to pay.
 */
export async function readPromoSettings(tx: Tx): Promise<PromoSettings | null> {
  assertInTransaction(tx, 'readPromoSettings');
  const rows = await tx.setting.findMany({
    where: { key: { in: [...KEYS] } },
    select: { key: true, value: true },
  });
  const byKey = new Map<string, unknown>(rows.map((row) => [row.key, row.value]));
  const stored = Object.fromEntries(
    Object.entries(PROMO_SETTING_KEYS).map(([field, key]) => [field, byKey.get(key)]),
  );
  return parsePromoSettings(stored);
}
