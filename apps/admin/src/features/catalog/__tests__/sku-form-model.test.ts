import { describe, expect, it } from 'vitest';
import {
  bpsToPercentText,
  emptySkuDraft,
  fixedPriceToTiyin,
  minMarginToTiyin,
  percentToBps,
  skuCreateBody,
  skuDraftOf,
  skuIssues,
  skuUpdateChange,
} from '../sku-form-model';

const SKU = {
  id: 'mksku000001',
  tab: null,
  labelUz: '50 ⭐',
  labelRu: '50 ⭐',
  quantity: 50,
  supplierSku: null,
  markupBps: 1200,
  minMarginTiyin: '200000',
  fixedPriceTiyin: null,
  isActive: true,
  sort: 0,
};

describe('percent → whole basis points (no float)', () => {
  it('reads "12.5" and "12,5" as 1250', () => {
    expect(percentToBps('12.5')).toBe(1250);
    expect(percentToBps('12,5')).toBe(1250);
  });

  it('keeps hundredths exact where a float would not (1.15 → 115, 0.29 → 29, 4.35 → 435)', () => {
    expect(percentToBps('1.15')).toBe(115);
    expect(percentToBps('0.29')).toBe(29);
    expect(percentToBps('4.35')).toBe(435);
    expect(percentToBps('100')).toBe(10_000);
    expect(percentToBps('0')).toBe(0);
  });

  it('refuses three decimals, above 100 %, signs and garbage', () => {
    for (const raw of ['12.555', '100.01', '101', '-1', '1e2', '', '12.', '.5', 'abc']) {
      expect(percentToBps(raw), raw).toBeNull();
    }
  });

  it('writes basis points back exactly', () => {
    expect(bpsToPercentText(1250)).toBe('12,5');
    expect(bpsToPercentText(1205)).toBe('12,05');
    expect(bpsToPercentText(1200)).toBe('12');
    expect(percentToBps(bpsToPercentText(1205))).toBe(1205);
  });
});

describe('minimum margin so‘m → tiyin', () => {
  it('takes 0, grouped thousands and the 100 mln top; refuses more', () => {
    expect(minMarginToTiyin('0')).toBe('0');
    expect(minMarginToTiyin('2 000')).toBe('200000');
    expect(minMarginToTiyin('1500,50')).toBe('150050');
    expect(minMarginToTiyin('100000000')).toBe('10000000000');
    expect(minMarginToTiyin('100000000,01')).toBeNull();
    expect(minMarginToTiyin('-5')).toBeNull();
  });
});

describe('SKU bodies', () => {
  it('a new package: every field as the API takes it', () => {
    const draft = {
      ...emptySkuDraft(6),
      labelUz: ' 5000 ⭐ ',
      labelRu: '5000 ⭐',
      quantity: '5000',
      markup: '12,5',
      minMargin: '2 000',
    };
    expect(skuCreateBody(draft)).toEqual({
      tab: null,
      labelUz: '5000 ⭐',
      labelRu: '5000 ⭐',
      quantity: 5000,
      supplierSku: null,
      markupBps: 1250,
      minMarginTiyin: '200000',
      fixedPriceTiyin: null,
      isActive: true,
      sort: 6,
    });
  });

  it('names the wrong fields', () => {
    const issues = skuIssues({ ...emptySkuDraft(0), markup: '12.555', quantity: '0' }, null);
    expect(issues).toMatchObject({ labelUz: 'required', quantity: 'invalid', markup: 'invalid' });
  });

  it('an edit sends only what changed', () => {
    const draft = { ...skuDraftOf(SKU), markup: '15' };
    expect(skuUpdateChange(SKU, draft)).toEqual({
      body: { markupBps: 1500 },
      empty: false,
      quantityChanged: false,
      fixedPriceToConfirm: false,
    });
  });

  it('an older supplier SKU left as it is blocks no other edit and is not sent (D-109)', () => {
    const old = { ...SKU, supplierSku: 'eski kod / 60 / x' };
    const draft = { ...skuDraftOf(old), markup: '15', isActive: false };
    expect(skuIssues(draft, old)).toEqual({});
    expect(skuUpdateChange(old, draft).body).toEqual({ markupBps: 1500, isActive: false });
    expect(skuUpdateChange(old, skuDraftOf(old))).toMatchObject({ body: null, empty: true });
    // A code typed now must have the shape; clearing the old one is fine.
    const typed = { ...draft, supplierSku: 'yana eski' };
    expect(skuIssues(typed, old)).toEqual({ supplierSku: 'invalid' });
    expect(skuUpdateChange(old, typed).body).toBeNull();
    expect(skuUpdateChange(old, { ...skuDraftOf(old), supplierSku: '' }).body).toEqual({
      supplierSku: null,
    });
    // A new package has no older code to keep.
    expect(skuIssues(draft, null)).toEqual({ supplierSku: 'invalid' });
  });

  it('an untouched draft is empty; a new quantity is flagged', () => {
    expect(skuUpdateChange(SKU, skuDraftOf(SKU))).toMatchObject({ body: null, empty: true });
    const bigger = skuUpdateChange(SKU, { ...skuDraftOf(SKU), quantity: '75' });
    // No fixed price on this package: nothing to restate (SA L-2).
    expect(bigger).toEqual({
      body: { quantity: 75 },
      empty: false,
      quantityChanged: true,
      fixedPriceToConfirm: false,
    });
  });
});

describe('fixed price so‘m → tiyin (D-87)', () => {
  it('blank is no fixed price (null); whole so‘m, grouped or with ",00", is taken', () => {
    expect(fixedPriceToTiyin('')).toEqual({ ok: true, tiyin: null });
    expect(fixedPriceToTiyin('   ')).toEqual({ ok: true, tiyin: null });
    expect(fixedPriceToTiyin('15 000')).toEqual({ ok: true, tiyin: '1500000' });
    expect(fixedPriceToTiyin('15000,00')).toEqual({ ok: true, tiyin: '1500000' });
    expect(fixedPriceToTiyin('1')).toEqual({ ok: true, tiyin: '100' });
    expect(fixedPriceToTiyin('100000000')).toEqual({ ok: true, tiyin: '10000000000' });
  });

  it('refuses 0, tiyin, more than 100 mln so‘m, signs and garbage', () => {
    for (const raw of ['0', '15000,50', '0,5', '100000001', '-15000', '1e4', 'abc', '15.000']) {
      expect(fixedPriceToTiyin(raw), raw).toEqual({ ok: false });
    }
  });
});

describe('fixed price in the SKU bodies', () => {
  const FIXED = { ...SKU, fixedPriceTiyin: '1500000' };

  it('a new package carries the typed fixed price', () => {
    const draft = {
      ...emptySkuDraft(0),
      labelUz: '60 UC',
      labelRu: '60 UC',
      quantity: '60',
      markup: '12',
      fixedPrice: '15 000',
    };
    expect(skuCreateBody(draft)).toMatchObject({ fixedPriceTiyin: '1500000' });
  });

  it('setting a fixed price sends it alone', () => {
    const draft = { ...skuDraftOf(SKU), fixedPrice: '16 000' };
    expect(skuUpdateChange(SKU, draft).body).toEqual({ fixedPriceTiyin: '1600000' });
  });

  it('the saved fixed price refills the field and is not sent again', () => {
    const draft = skuDraftOf(FIXED);
    expect(fixedPriceToTiyin(draft.fixedPrice)).toEqual({ ok: true, tiyin: '1500000' });
    expect(skuUpdateChange(FIXED, draft)).toMatchObject({ body: null, empty: true });
  });

  it('clearing the field removes the fixed price: null', () => {
    const draft = { ...skuDraftOf(FIXED), fixedPrice: '' };
    expect(skuUpdateChange(FIXED, draft).body).toEqual({ fixedPriceTiyin: null });
  });

  it('a wrong fixed price names the field and blocks both bodies', () => {
    for (const fixedPrice of ['0', '15000,50', '100000001']) {
      const draft = { ...skuDraftOf(SKU), fixedPrice };
      expect(skuIssues(draft, SKU), fixedPrice).toEqual({ fixedPrice: 'invalid' });
      expect(skuCreateBody(draft), fixedPrice).toBeNull();
      expect(skuUpdateChange(SKU, draft).body, fixedPrice).toBeNull();
    }
  });
});
