import type { AdminSkuCreateBody } from '@repo/shared';
import type { AdminActor } from '../../../../common/admin/audit-actor';
import { AppError } from '../../../../common/exceptions/app-error';
import {
  AdminSkuStepUpView,
  requireSkuCode,
  skuBoundAsked,
  skuCreateBound,
  skuUpdateNeedsCode,
} from '../admin-catalog-sku-step-up';
import type { AdminSkuSource, CatalogWriteStore } from '../admin-catalog-write.repository';

// K15 A-3: a package write needs the step-up code when a price really changes, when the size or
// supplier SKU of a package that has a fixed price or a supplier SKU changes (D-109), and for every
// new package (SA M-2).
const formula = {
  markupBps: 1500,
  minMarginTiyin: 0n,
  fixedPriceTiyin: null,
  quantity: 60,
  supplierSku: 'S-60',
};
const fixed = { ...formula, fixedPriceTiyin: 1_300_000n };
/** Neither a fixed price nor a supplier SKU. */
const plain = { ...formula, supplierSku: null };
const admin = {
  kind: 'ADMIN',
  permission: 'catalog.skuUpdate',
  adminId: 'a1',
  sessionId: 's1',
  ip: null,
} as unknown as AdminActor;

function detailsOf(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof AppError) return error.details;
    throw error;
  }
  return 'passed';
}

describe('skuUpdateNeedsCode', () => {
  it('a price field: only a real change', () => {
    expect(skuUpdateNeedsCode(formula, {})).toBe(false);
    expect(skuUpdateNeedsCode(formula, { markupBps: 1500, fixedPriceTiyin: null })).toBe(false);
    expect(skuUpdateNeedsCode(formula, { markupBps: 1501 })).toBe(true);
    expect(skuUpdateNeedsCode(formula, { minMarginTiyin: '100' })).toBe(true);
    expect(skuUpdateNeedsCode(formula, { fixedPriceTiyin: '1300000' })).toBe(true);
    expect(skuUpdateNeedsCode(fixed, { fixedPriceTiyin: '1300000' })).toBe(false);
    expect(skuUpdateNeedsCode(fixed, { fixedPriceTiyin: null })).toBe(true);
  });

  it('a package with a supplier SKU: another size or SKU, or none, needs the code (D-109)', () => {
    expect(skuUpdateNeedsCode(formula, { supplierSku: 'S-75' })).toBe(true);
    expect(skuUpdateNeedsCode(formula, { supplierSku: null })).toBe(true);
    expect(skuUpdateNeedsCode(formula, { quantity: 8100 })).toBe(true);
    expect(skuUpdateNeedsCode(formula, { quantity: 60, supplierSku: 'S-60' })).toBe(false);
    expect(skuUpdateNeedsCode(formula, { labelUz: '8100 UC' } as object)).toBe(false);
  });

  it('a package with neither: a new size and the first supplier SKU need none', () => {
    expect(skuUpdateNeedsCode(plain, { quantity: 75, supplierSku: 'S-75' })).toBe(false);
  });

  it('a package with a fixed price: size or supplier SKU, the first one too', () => {
    expect(skuUpdateNeedsCode({ ...fixed, supplierSku: null }, { supplierSku: 'S-60' })).toBe(true);
    expect(skuUpdateNeedsCode(fixed, { quantity: 75, fixedPriceTiyin: '1300000' })).toBe(true);
    expect(skuUpdateNeedsCode(fixed, { supplierSku: 'S-75' })).toBe(true);
    expect(skuUpdateNeedsCode(fixed, { supplierSku: null })).toBe(true);
    expect(skuUpdateNeedsCode(fixed, { quantity: 60, supplierSku: 'S-60' })).toBe(false);
  });
});

describe('the bindings', () => {
  it('a PATCH binds the five fields exactly as sent and drops absent ones', () => {
    expect(skuBoundAsked({ markupBps: 10 })).toEqual({ markupBps: 10 });
    expect(skuBoundAsked({ fixedPriceTiyin: null, quantity: 5, supplierSku: null })).toEqual({
      fixedPriceTiyin: null,
      quantity: 5,
      supplierSku: null,
    });
    expect(skuBoundAsked({})).toEqual({});
  });

  it('a new package binds every create field, fixed price or not (SA M-2)', () => {
    const body = {
      labelUz: 'a',
      labelRu: 'b',
      quantity: 75,
      markupBps: 1200,
      minMarginTiyin: '0',
      isActive: true,
      sort: 1,
    } as AdminSkuCreateBody;
    const withMeta = { ...body, reason: 'why not', otp: { challengeId: 'c', code: '1' } };
    expect(skuCreateBound(withMeta)).toEqual(body);
    const priced = { ...body, fixedPriceTiyin: '1500000', supplierSku: 'S', tab: null };
    expect(skuCreateBound(priced)).toEqual(priced);
  });
});

describe('requireSkuCode', () => {
  it('asks the panel for the code only when needed and none was verified', () => {
    expect(detailsOf(() => requireSkuCode(admin, true, false))).toEqual({
      field: 'otp',
      reason: 'OTP_REQUIRED',
    });
    expect(detailsOf(() => requireSkuCode(admin, true, true))).toBe('passed');
    expect(detailsOf(() => requireSkuCode(admin, false, false))).toBe('passed');
  });
});

describe('AdminSkuStepUpView', () => {
  const PRODUCT = { nameUz: 'PUBG Mobile UC', nameRu: 'PUBG Mobile UC (ru)' };
  const store = (sku: AdminSkuSource | null, product: object | null = PRODUCT) =>
    ({
      transaction: <T>(fn: (tx: never) => Promise<T>) => fn(undefined as never),
      skuProductId: () => Promise.resolve(sku === null ? null : 'p1'),
      sku: () => Promise.resolve(sku),
      product: () => Promise.resolve(product),
    }) as unknown as Pick<CatalogWriteStore, 'transaction' | 'skuProductId' | 'sku' | 'product'>;
  const row = { ...fixed, labelUz: '60 UC', labelRu: '60 UC ru' } as unknown as AdminSkuSource;
  const named = { productUz: PRODUCT.nameUz, productRu: PRODUCT.nameRu };

  it('reads the row, applies the rule and names product + package; an unknown SKU is 404', async () => {
    const view = new AdminSkuStepUpView(store(row));
    const sku = { ...named, labelUz: '60 UC', labelRu: '60 UC ru' };
    await expect(view.update('s1', { quantity: 75 })).resolves.toEqual({ needsCode: true, sku });
    await expect(view.update('s1', { labelUz: 'x' } as object)).resolves.toEqual({
      needsCode: false,
      sku,
    });
    await expect(new AdminSkuStepUpView(store(null)).update('s1', {})).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('a new package: product names read, labels as bound; an unknown product is 404', async () => {
    const label = { labelUz: '75 UC', labelRu: '75 UC ru' };
    await expect(new AdminSkuStepUpView(store(row)).create('p1', label)).resolves.toEqual({
      ...named,
      ...label,
    });
    await expect(
      new AdminSkuStepUpView(store(row, null)).create('p1', label),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
