// Create-only promo seed (phase 10, D-72 (5)): the four designed discount tiers, written only while
// the DiscountTier table is empty (review SA I-2). Once any tier exists the owner manages them (price,
// cap, validity, active flag, a tier removed from sale), so a re-run adds nothing back — not even a
// default tier the owner chose to drop. The promo rates are not seeded here: migration
// p10_promo_checks writes the four Setting rows.
import { DISCOUNT_TIERS_DEFAULT } from '@repo/shared';
import type { PrismaClient } from '../../src/index.js';

// Arbitrary constant: serialises concurrent seed runs (the emptiness check and the inserts are one
// critical section).
const PROMO_SEED_LOCK_KEY = 7_303_002;

/** Returns how many tiers this run created (0 when any tier already exists). */
export async function seedDiscountTiers(db: PrismaClient): Promise<number> {
  return db.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(${PROMO_SEED_LOCK_KEY}::bigint)`;
    if ((await tx.discountTier.count()) > 0) return 0;
    for (const tier of DISCOUNT_TIERS_DEFAULT) {
      await tx.discountTier.create({
        data: {
          bps: tier.bps,
          priceCoins: tier.priceCoins,
          maxDiscountTiyin: tier.maxDiscountTiyin,
          validDays: tier.validDays,
        },
      });
    }
    return DISCOUNT_TIERS_DEFAULT.length;
  });
}
