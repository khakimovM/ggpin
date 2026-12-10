import { describe, expect, it } from 'vitest';
import { AdminSkuCreateBodySchema, AdminSkuUpdateBodySchema } from './admin-catalog-schemas';
import { ADMIN_SKU_BOUND_FIELDS, ADMIN_SKU_PRICE_FIELDS } from './admin-sku-step-up-fields';
import { AdminReasonOtpBodySchema } from './admin-common-schemas';
import { AdminConfirmationBodySchema, adminConfirmationCanonical } from './admin-confirm-schemas';
import { ADMIN_OTP_PERMISSIONS } from './admin-route-lists';

// K15 A-3: the step-up code for unblock, unfreeze and a SKU price change; the body shapes that
// carry it and the confirmation bodies the code is bound to.
const ID = 'cmuser000000000000000001';
const OTP = { challengeId: 'a'.repeat(32), code: '123456' };

describe('K15 A-3 confirmation bodies', () => {
  it.each(['users.unblock', 'users.unfreeze'] as const)('%s binds the user only', (action) => {
    expect(AdminConfirmationBodySchema.parse({ action, targetId: ID })).toEqual({
      action,
      targetId: ID,
    });
    expect(
      AdminConfirmationBodySchema.safeParse({ action, targetId: ID, amountTiyin: '1' }).success,
    ).toBe(false);
  });

  it('catalog.skuUpdate needs at least one bound field, in the PATCH shapes', () => {
    const sku = (extra: object) =>
      AdminConfirmationBodySchema.safeParse({ action: 'catalog.skuUpdate', targetId: ID, ...extra })
        .success;
    expect(sku({})).toBe(false);
    expect(sku({ labelUz: 'X' })).toBe(false);
    expect(sku({ markupBps: 1600 })).toBe(true);
    expect(sku({ minMarginTiyin: '0' })).toBe(true);
    expect(sku({ fixedPriceTiyin: null })).toBe(true);
    expect(sku({ markupBps: 10_001 })).toBe(false);
    expect(sku({ minMarginTiyin: '10000000001' })).toBe(false);
    // Review fix 2: the size and supplier SKU of a fixed-price package are bound too.
    expect(sku({ quantity: 75 })).toBe(true);
    expect(sku({ supplierSku: null })).toBe(true);
    expect(sku({ quantity: 0 })).toBe(false);
  });

  it('catalog.skuCreate binds every create field (fixed price or not, SA M-2)', () => {
    const create = {
      action: 'catalog.skuCreate',
      targetId: ID,
      labelUz: '75 UC',
      labelRu: '75 UC',
      quantity: 75,
      markupBps: 0,
      minMarginTiyin: '0',
      isActive: true,
      sort: 0,
    };
    const ok = (extra: Record<string, unknown>) =>
      AdminConfirmationBodySchema.safeParse({ ...create, ...extra }).success;
    expect(ok({})).toBe(true); // a formula package needs (and binds) a code too
    expect(ok({ fixedPriceTiyin: '1500000', supplierSku: 'S', tab: 'UC' })).toBe(true);
    expect(ok({ fixedPriceTiyin: null, tab: null })).toBe(true);
    expect(ok({ reason: 'not bound' })).toBe(false);
    expect(ok({ otp: { challengeId: 'a'.repeat(32), code: '123456' } })).toBe(false);
    for (const field of [
      'labelUz',
      'labelRu',
      'quantity',
      'markupBps',
      'minMarginTiyin',
      'isActive',
      'sort',
    ]) {
      const { [field]: _gone, ...without } = create as Record<string, unknown>;
      expect(AdminConfirmationBodySchema.safeParse(without).success, field).toBe(false);
    }
    const one = AdminConfirmationBodySchema.parse(create);
    for (const changed of [{ labelUz: '80 UC' }, { isActive: false }, { sort: 1 }, { tab: 'X' }]) {
      const other = AdminConfirmationBodySchema.parse({ ...create, ...changed });
      expect(adminConfirmationCanonical(other)).not.toBe(adminConfirmationCanonical(one));
    }
  });

  it('the binding differs for another price', () => {
    const one = AdminConfirmationBodySchema.parse({
      action: 'catalog.skuUpdate',
      targetId: ID,
      markupBps: 1,
    });
    const two = AdminConfirmationBodySchema.parse({
      action: 'catalog.skuUpdate',
      targetId: ID,
      markupBps: 2,
    });
    expect(adminConfirmationCanonical(one)).not.toBe(adminConfirmationCanonical(two));
  });

  it('the four actions are in ADMIN_OTP_PERMISSIONS; the price and bound fields', () => {
    const actions = ['users.unblock', 'users.unfreeze', 'catalog.skuCreate', 'catalog.skuUpdate'];
    for (const p of actions) expect(ADMIN_OTP_PERMISSIONS).toContain(p);
    expect([...ADMIN_SKU_PRICE_FIELDS]).toEqual(['markupBps', 'minMarginTiyin', 'fixedPriceTiyin']);
    expect([...ADMIN_SKU_BOUND_FIELDS]).toEqual([
      'markupBps',
      'minMarginTiyin',
      'fixedPriceTiyin',
      'quantity',
      'supplierSku',
    ]);
  });
});

describe('K15 A-3 write bodies', () => {
  it('unblock / unfreeze take { reason, otp? } and nothing else', () => {
    expect(AdminReasonOtpBodySchema.safeParse({ reason: 'checked reason' }).success).toBe(true);
    expect(AdminReasonOtpBodySchema.safeParse({ reason: 'checked reason', otp: OTP }).success).toBe(
      true,
    );
    expect(AdminReasonOtpBodySchema.safeParse({ reason: 'checked reason', x: 1 }).success).toBe(
      false,
    );
  });

  it('a new package may carry the code', () => {
    const body = {
      labelUz: 'a',
      labelRu: 'b',
      quantity: 75,
      markupBps: 1200,
      minMarginTiyin: '0',
      fixedPriceTiyin: '1500000',
      isActive: true,
      sort: 1,
    };
    expect(AdminSkuCreateBodySchema.safeParse({ ...body, otp: OTP }).success).toBe(true);
  });

  it('a SKU PATCH of only otp (and a reason) is no change', () => {
    expect(AdminSkuUpdateBodySchema.safeParse({ otp: OTP }).success).toBe(false);
    expect(AdminSkuUpdateBodySchema.safeParse({ otp: OTP, reason: 'r' }).success).toBe(false);
    expect(AdminSkuUpdateBodySchema.safeParse({ markupBps: 1, otp: OTP }).success).toBe(true);
  });
});
