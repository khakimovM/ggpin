import { randomUUID } from 'node:crypto';
import { AdminProductDetailResponseSchema, AdminSkuResponseSchema } from '@repo/shared';
import { catalogKit, packageBody } from './admin-catalog-write.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// D-87 (5): the owner's fixed package price on the catalog writes, real app: OWNER only (no step-up
// code), the audit with before/after, the Idempotency-Key replay and 409 (the request hash covers
// the new field), set and clear with null, one adminAction alert per change, the no-op.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const cat = catalogKit(t, kit);
const A = '/api/v1/admin';

describe('admin catalog writes: fixed package price (D-87)', () => {
  let owner: Session;
  // A session per test: the admin write limit is 30 a minute per session (docs/04 «Limitlar»).
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  it('OPERATOR and SUPPORT get 404 and nothing is written; OWNER sets it without a code', async () => {
    const rows = await cat.product();
    for (const role of ['OPERATOR', 'SUPPORT'] as const) {
      const who = await kit.session(role);
      const answers = await Promise.all([
        cat.patch(who, `skus/${rows.skuId}`, { fixedPriceTiyin: '1300000' }),
        cat.post(who, `products/${rows.productId}/skus`, packageBody({ fixedPriceTiyin: '100' })),
      ]);
      expect(answers.map((res) => res.statusCode)).toEqual([404, 404]);
    }
    const sku = await t.db().sku.findUniqueOrThrow({ where: { id: rows.skuId } });
    expect(sku.fixedPriceTiyin).toBeNull();
    expect(await t.db().sku.count({ where: { productId: rows.productId } })).toBe(1);
    expect(await cat.audits('SKU_UPDATE', rows.skuId)).toEqual([]);

    const res = await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: '1300000' });
    expect(res.statusCode).toBe(200);
    expect(AdminSkuResponseSchema.parse(dataOf(res)).sku.fixedPriceTiyin).toBe('1300000');
  });

  it('set: audited before/after, read back by GET, one alert; replay; 409 on a changed body', async () => {
    const rows = await cat.product();
    const key = randomUUID();
    const body = { fixedPriceTiyin: '1300000' };
    const done = AdminSkuResponseSchema.parse(
      dataOf(await cat.patch(owner, `skus/${rows.skuId}`, body, key)),
    );
    expect(done).toMatchObject({
      applied: true,
      sku: { id: rows.skuId, fixedPriceTiyin: '1300000' },
    });
    const [row, ...more] = await cat.audits('SKU_UPDATE', rows.skuId);
    expect(more).toEqual([]);
    expect(row).toMatchObject({ id: done.auditId, actorId: owner.admin.id, targetType: 'Sku' });
    expect(row?.before).toEqual({ fixedPriceTiyin: null });
    expect(row?.after).toMatchObject({ fixedPriceTiyin: '1300000', adminRole: 'OWNER' });
    expect(await kit.alerts('adminAction', done.auditId ?? '')).toBe(1);

    const detail = await t.request(
      'GET',
      `${A}/products/${rows.productId}`,
      t.spa({ cookie: owner.cookie }),
    );
    const product = AdminProductDetailResponseSchema.parse(dataOf(detail));
    expect(product.skus.find((sku) => sku.id === rows.skuId)?.fixedPriceTiyin).toBe('1300000');

    // The same key and body: the first answer, nothing new written, no second alert.
    const again = await cat.patch(owner, `skus/${rows.skuId}`, body, key);
    expect(dataOf(again)).toMatchObject({ auditId: done.auditId, applied: false });
    expect(await kit.alerts('adminAction', done.auditId ?? '')).toBe(1);
    // The same key with ANOTHER fixed price: the request hash differs.
    for (const other of [{ fixedPriceTiyin: '1400000' }, { fixedPriceTiyin: null }]) {
      const conflict = await cat.patch(owner, `skus/${rows.skuId}`, other, key);
      expect(conflict.statusCode).toBe(409);
      expect(errorOf(conflict).code).toBe('IDEMPOTENCY_CONFLICT');
    }
    expect(await cat.audits('SKU_UPDATE', rows.skuId)).toHaveLength(1);
  });

  it('null clears it (audited, alerted); the same value again is a no-op (applied false, no alert)', async () => {
    const rows = await cat.product();
    await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: '1300000' });
    const noop = await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: '1300000' });
    expect(dataOf(noop)).toMatchObject({ auditId: null, applied: false });

    const cleared = AdminSkuResponseSchema.parse(
      dataOf(await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: null })),
    );
    expect(cleared).toMatchObject({ applied: true, sku: { fixedPriceTiyin: null } });
    const audits = await cat.audits('SKU_UPDATE', rows.skuId);
    expect(audits).toHaveLength(2);
    expect(audits[1]?.before).toEqual({ fixedPriceTiyin: '1300000' });
    expect(audits[1]?.after).toMatchObject({ fixedPriceTiyin: null });
    expect(await kit.alerts('adminAction', cleared.auditId ?? '')).toBe(1);
    const sku = await t.db().sku.findUniqueOrThrow({ where: { id: rows.skuId } });
    expect(sku.fixedPriceTiyin).toBeNull();

    const stillNone = await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: null });
    expect(dataOf(stillNone)).toMatchObject({ auditId: null, applied: false });
    expect(await cat.audits('SKU_UPDATE', rows.skuId)).toHaveLength(2);
  });

  it('a new package with a fixed price: audited whole, alerted', async () => {
    const rows = await cat.product();
    const res = await cat.post(
      owner,
      `products/${rows.productId}/skus`,
      packageBody({ fixedPriceTiyin: '2500000' }),
    );
    const created = AdminSkuResponseSchema.parse(dataOf(res));
    expect(created.sku.fixedPriceTiyin).toBe('2500000');
    const [row] = await cat.audits('SKU_CREATE', rows.productId);
    expect(row?.after).toMatchObject({ skuId: created.sku.id, fixedPriceTiyin: '2500000' });
    expect(await kit.alerts('adminAction', created.auditId ?? '')).toBe(1);
  });

  it('refuses part of a so‘m, zero, a negative or a too big price, and a number (400); unknown package 404', async () => {
    const rows = await cat.product();
    for (const fixedPriceTiyin of ['150', '0', '-100', '10000000100', 1_300_000, '1e6', '']) {
      const res = await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin });
      expect(res.statusCode).toBe(400);
      expect(errorOf(res).code).toBe('VALIDATION_ERROR');
    }
    const bigCreate = await cat.post(
      owner,
      `products/${rows.productId}/skus`,
      packageBody({ fixedPriceTiyin: '10000000100' }),
    );
    expect(bigCreate.statusCode).toBe(400);
    // A domain refusal names the field (docs/04 «Xatolar (admin)»).
    const half = await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: '150' });
    expect(errorOf(half)).toEqual({
      code: 'VALIDATION_ERROR',
      details: [{ path: 'fixedPriceTiyin', code: 'INVALID' }],
    });
    const top = await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: '10000000000' });
    expect(dataOf(top)).toMatchObject({ applied: true, sku: { fixedPriceTiyin: '10000000000' } });

    const unknown = await cat.patch(owner, 'skus/cmnope0000000000000000001', {
      fixedPriceTiyin: '100',
    });
    expect(unknown.statusCode).toBe(404);
    expect(errorOf(unknown).code).toBe('NOT_FOUND');
  });

  it('SA L-2: a new quantity of a fixed-price package must restate the price (400 REQUIRED)', async () => {
    const rows = await cat.product();
    await cat.patch(owner, `skus/${rows.skuId}`, { fixedPriceTiyin: '1300000' });
    const bare = await cat.patch(owner, `skus/${rows.skuId}`, { quantity: 60 });
    expect(bare.statusCode).toBe(400);
    expect(errorOf(bare)).toEqual({
      code: 'VALIDATION_ERROR',
      details: [{ path: 'fixedPriceTiyin', code: 'REQUIRED' }],
    });
    const unchanged = await t.db().sku.findUniqueOrThrow({ where: { id: rows.skuId } });
    expect([unchanged.quantity, unchanged.fixedPriceTiyin]).toEqual([50, 1_300_000n]);
    expect(await cat.audits('SKU_UPDATE', rows.skuId)).toHaveLength(1);

    const restated = await cat.patch(owner, `skus/${rows.skuId}`, {
      quantity: 60,
      fixedPriceTiyin: '1300000',
    });
    expect(dataOf(restated)).toMatchObject({
      applied: true,
      sku: { quantity: 60, fixedPriceTiyin: '1300000' },
    });
    const confirmedRow = (await cat.audits('SKU_UPDATE', rows.skuId))[1];
    expect(confirmedRow?.before).toEqual({ quantity: 50 });
    // SA I-8: the fixed price confirmed for the new size is written to the audit row.
    expect(confirmedRow?.after).toMatchObject({
      quantity: 60,
      fixedPriceConfirmedTiyin: '1300000',
    });

    const dropped = await cat.patch(owner, `skus/${rows.skuId}`, {
      quantity: 70,
      fixedPriceTiyin: null,
    });
    expect(dataOf(dropped)).toMatchObject({ sku: { quantity: 70, fixedPriceTiyin: null } });
    // Without a fixed price a quantity edit needs nothing more.
    const plain = await cat.patch(owner, `skus/${rows.skuId}`, { quantity: 80 });
    expect(plain.statusCode).toBe(200);
  });
});
