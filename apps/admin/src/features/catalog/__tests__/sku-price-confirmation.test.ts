// K15 A-3, D-109: which package edits ask for the step-up code, and what the code is bound to.
import { describe, expect, it } from 'vitest';
import { pubg } from './sku-price-code.kit';
import { skuCreateConfirmation, skuUpdateConfirmation } from '../sku-price-confirmation';

const REASON = 'Narxni egasi bilan kelishdik';

describe('skuUpdateConfirmation / skuCreateConfirmation', () => {
  it('a price change binds every sent bound field; no change, no code', () => {
    const { formula } = pubg();
    expect(skuUpdateConfirmation(formula, { labelUz: 'X' })).toBeNull();
    expect(skuUpdateConfirmation(formula, { markupBps: formula.markupBps })).toBeNull();
    expect(
      skuUpdateConfirmation(formula, { markupBps: formula.markupBps + 1, quantity: 5 }),
    ).toEqual({
      action: 'catalog.skuUpdate',
      targetId: formula.id,
      markupBps: formula.markupBps + 1,
      quantity: 5,
    });
  });

  it('a package with a supplier SKU: another size or SKU needs the code; without one, none (D-109)', () => {
    const { formula } = pubg();
    expect(formula.supplierSku).not.toBeNull();
    const target = { action: 'catalog.skuUpdate', targetId: formula.id };
    for (const next of [{ quantity: 8100 }, { supplierSku: 'S-9' }, { supplierSku: null }]) {
      expect(skuUpdateConfirmation(formula, next)).toEqual({ ...target, ...next });
    }
    const plain = { ...formula, supplierSku: null };
    expect(skuUpdateConfirmation(plain, { quantity: 8100, supplierSku: 'S-9' })).toBeNull();
  });

  it('a fixed-price package: a new size or supplier SKU needs the code', () => {
    const { fixed } = pubg();
    const restated = { quantity: fixed.quantity + 5, fixedPriceTiyin: fixed.fixedPriceTiyin };
    expect(skuUpdateConfirmation(fixed, restated)).toEqual({
      action: 'catalog.skuUpdate',
      targetId: fixed.id,
      ...restated,
    });
    expect(skuUpdateConfirmation(fixed, { supplierSku: 'OTHER' })).toMatchObject({
      supplierSku: 'OTHER',
    });
    expect(skuUpdateConfirmation(fixed, { fixedPriceTiyin: fixed.fixedPriceTiyin })).toBeNull();
  });

  it('force (the API said OTP_REQUIRED): the code for what is sent', () => {
    const { formula } = pubg();
    expect(skuUpdateConfirmation(formula, { quantity: 5 }, true)).toEqual({
      action: 'catalog.skuUpdate',
      targetId: formula.id,
      quantity: 5,
    });
    expect(skuUpdateConfirmation(formula, { labelUz: 'X' }, true)).toBeNull();
  });

  it('a new package: the code always, bound to every field', () => {
    const base = {
      labelUz: 'a',
      labelRu: 'b',
      quantity: 75,
      markupBps: 1200,
      minMarginTiyin: '0',
      isActive: true,
      sort: 1,
    };
    // SA M-2: a formula package needs the code too; every create field is bound, reason/otp not.
    expect(skuCreateConfirmation('p1', base)).toEqual({
      action: 'catalog.skuCreate',
      targetId: 'p1',
      ...base,
    });
    const priced = { ...base, fixedPriceTiyin: '1500000', supplierSku: null, tab: null };
    expect(
      skuCreateConfirmation('p1', {
        ...priced,
        reason: REASON,
        otp: { challengeId: 'c', code: '1' },
      }),
    ).toEqual({ action: 'catalog.skuCreate', targetId: 'p1', ...priced });
  });
});
