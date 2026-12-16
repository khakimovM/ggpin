import { randomUUID } from 'node:crypto';
import { catalogKit, packageBody } from './admin-catalog-write.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// K15 A-3 (review fix 2): the step-up code can not be dodged around the price. A package WITH a
// fixed price or a supplier SKU (D-109) needs the code when its quantity or supplier SKU changes (it
// would sell or deliver something else), and every new package needs it. The code binds those
// fields: a code for one size or supplier SKU does not save another. On the real app.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const cat = catalogKit(t);
const FIXED = '1300000';

const otpField = (res: Parameters<typeof errorOf>[0]) => errorOf(res).details;
const OTP_REQUIRED = [{ path: 'otp', code: 'OTP_REQUIRED' }];

describe('K15 A-3: a package with a fixed price', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });
  const patch = (skuId: string, body: object) =>
    cat.send(owner, 'PATCH', `skus/${skuId}`, body, randomUUID());

  async function fixedSku(): Promise<string> {
    const rows = await cat.product();
    await t.db().sku.update({
      where: { id: rows.skuId },
      data: { fixedPriceTiyin: BigInt(FIXED), supplierSku: 'S-50' },
    });
    return rows.skuId;
  }

  it('a new quantity or supplier SKU without a code: OTP_REQUIRED, nothing changes', async () => {
    const skuId = await fixedSku();
    const size = await patch(skuId, { quantity: 75, fixedPriceTiyin: FIXED });
    expect(size.statusCode).toBe(400);
    expect(otpField(size)).toEqual(OTP_REQUIRED);
    const supplier = await patch(skuId, { supplierSku: 'S-75' });
    expect(supplier.statusCode).toBe(400);
    expect(otpField(supplier)).toEqual(OTP_REQUIRED);
    const sku = await t.db().sku.findUniqueOrThrow({ where: { id: skuId } });
    expect(sku).toMatchObject({ quantity: 50, supplierSku: 'S-50' });
  });

  it('the code binds the size: 75 does not save 80; the right one saves and is audited', async () => {
    const skuId = await fixedSku();
    const bound = { quantity: 75, fixedPriceTiyin: FIXED };
    const otp = await kit.code(owner, { action: 'catalog.skuUpdate', targetId: skuId, ...bound });
    const other = await patch(skuId, { quantity: 80, fixedPriceTiyin: FIXED, otp });
    expect(other.statusCode).toBe(422);
    expect(errorOf(other).code).toBe('CODE_INVALID');
    const code = await kit.code(owner, { action: 'catalog.skuUpdate', targetId: skuId, ...bound });
    const saved = await patch(skuId, { ...bound, otp: code });
    expect(dataOf(saved)).toMatchObject({ applied: true });
    const audit = await t.db().auditLog.findUniqueOrThrow({
      where: { id: dataOf<{ auditId: string }>(saved).auditId },
    });
    expect(audit.after).toMatchObject({ quantity: 75, otpVerified: true });
  });

  it('a formula package takes a new size and its FIRST supplier SKU without a code, not the next', async () => {
    const rows = await cat.product();
    const bound = { action: 'catalog.skuUpdate' as const, targetId: rows.skuId };
    const early = await kit.post(owner, 'confirmations', { ...bound, quantity: 80 }, null);
    expect(early.statusCode).toBe(400);
    expect(otpField(early)).toEqual([{ path: 'action', code: 'OTP_NOT_REQUIRED' }]);
    const res = await patch(rows.skuId, { quantity: 75, supplierSku: 'S-75' });
    expect(dataOf(res)).toMatchObject({ applied: true });

    // D-109: the package has a supplier SKU now, so another SKU or size needs the code.
    for (const next of [{ supplierSku: 'S-80' }, { quantity: 80 }]) {
      const refused = await patch(rows.skuId, next);
      expect(refused.statusCode).toBe(400);
      expect(otpField(refused)).toEqual(OTP_REQUIRED);
    }
    const sku = await t.db().sku.findUniqueOrThrow({ where: { id: rows.skuId } });
    expect(sku).toMatchObject({ quantity: 75, supplierSku: 'S-75' });
    expect(dataOf(await patch(rows.skuId, { labelUz: 'Yangi nom' }))).toMatchObject({
      applied: true,
    });
    for (const next of [{ supplierSku: 'S-80' }, { quantity: 80 }]) {
      const otp = await kit.code(owner, { ...bound, ...next });
      const saved = await patch(rows.skuId, { ...next, otp });
      expect(dataOf(saved)).toMatchObject({ applied: true });
    }
  });
});

describe('K15 A-3 + SA M-2: every new package needs the code', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });
  const create = (productId: string, body: object) =>
    cat.send(owner, 'POST', `products/${productId}/skus`, body, randomUUID());
  const bound = (productId: string, body: Record<string, unknown>) => ({
    action: 'catalog.skuCreate' as const,
    targetId: productId,
    labelUz: String(body['labelUz']),
    labelRu: String(body['labelRu']),
    quantity: Number(body['quantity']),
    markupBps: Number(body['markupBps']),
    minMarginTiyin: String(body['minMarginTiyin']),
    isActive: body['isActive'] === true,
    sort: Number(body['sort']),
    ...(typeof body['fixedPriceTiyin'] === 'string'
      ? { fixedPriceTiyin: body['fixedPriceTiyin'] }
      : {}),
  });

  it('a fixed price: without a code OTP_REQUIRED; the code binds the price', async () => {
    const rows = await cat.product();
    const body = packageBody({ fixedPriceTiyin: '1500000' });
    const res = await create(rows.productId, body);
    expect(res.statusCode).toBe(400);
    expect(otpField(res)).toEqual(OTP_REQUIRED);
    expect(await t.db().sku.count({ where: { productId: rows.productId } })).toBe(1);

    const confirmation = bound(rows.productId, body);
    const cheaper = await kit.code(owner, { ...confirmation, fixedPriceTiyin: '100000' });
    const wrong = await create(rows.productId, { ...body, otp: cheaper });
    expect(wrong.statusCode).toBe(422);
    const otp = await kit.code(owner, confirmation);
    const saved = await create(rows.productId, { ...body, otp });
    expect(saved.statusCode).toBe(200);
    const audit = await t.db().auditLog.findUniqueOrThrow({
      where: { id: dataOf<{ auditId: string }>(saved).auditId },
    });
    expect(audit).toMatchObject({ action: 'SKU_CREATE', actorId: owner.admin.id });
    expect(audit.after).toMatchObject({ fixedPriceTiyin: '1500000', otpVerified: true });
  });

  it('a formula package at markup 0 / margin 0 needs the code too; it binds every field', async () => {
    const rows = await cat.product();
    const body = packageBody({ quantity: 80, markupBps: 0, minMarginTiyin: '0' });
    const plain = await create(rows.productId, body);
    expect(plain.statusCode).toBe(400);
    expect(otpField(plain)).toEqual(OTP_REQUIRED);
    expect(await t.db().sku.count({ where: { productId: rows.productId, quantity: 80 } })).toBe(0);

    const confirmation = bound(rows.productId, body);
    for (const other of [{ labelUz: 'boshqa' }, { isActive: false }, { sort: 9 }]) {
      const otp = await kit.code(owner, { ...confirmation, ...other });
      const refused = await create(rows.productId, { ...body, otp });
      expect(refused.statusCode).toBe(422);
    }
    const otp = await kit.code(owner, confirmation);
    const saved = await create(rows.productId, { ...body, otp });
    expect(saved.statusCode).toBe(200);
    const audit = await t.db().auditLog.findUniqueOrThrow({
      where: { id: dataOf<{ auditId: string }>(saved).auditId },
    });
    expect(audit.after).toMatchObject({ markupBps: 0, otpVerified: true });
  });

  it('confirmations: an unknown product 404; OPERATOR 404', async () => {
    const ghost = 'cmghost0000000000000000001';
    const body = bound(ghost, packageBody({ fixedPriceTiyin: '1500000' }));
    expect((await kit.post(owner, 'confirmations', body, null)).statusCode).toBe(404);
    const rows = await cat.product();
    const operator = await kit.session('OPERATOR');
    const asOperator = { ...body, targetId: rows.productId };
    expect((await kit.post(operator, 'confirmations', asOperator, null)).statusCode).toBe(404);
  });
});
