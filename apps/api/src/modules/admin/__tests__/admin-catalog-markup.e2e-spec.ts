import { randomUUID } from 'node:crypto';
import { AdminProductMarkupResponseSchema } from '@repo/shared';
import { catalogKit, type CatalogRows } from './admin-catalog-write.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// «Ustamani hammaga qo‘llash» (docs/04 «Katalog») on the real app and database: roles, the code
// bound to this product and percent, the one audit row and alert, fixed prices left alone, the
// stale page (409), the replay and the races with another admin's package edit.
const t = useAdminE2e();
const kit = adminWriteKit(t);
const cat = catalogKit(t, kit);
const REASON = 'O‘yinlar ustamasi 10 foiz';
const FIXED = 1_300_000n;
const GHOST = 'cmghost0000000000000000001';

interface Seen {
  readonly id: string;
  readonly markupBps: number;
}

describe('POST /admin/products/:id/markup', () => {
  let owner: Session;
  // A session per test: the admin write limit is 30 a minute per session (docs/04 «Limitlar»).
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  /** Three formula packages (1500, 2000 and an inactive 1000) and one with a fixed price. */
  async function product(): Promise<CatalogRows & { seen: Seen[]; fixedId: string }> {
    const rows = await cat.product();
    const add = (quantity: number, data: object) =>
      t.db().sku.create({
        data: {
          productId: rows.productId,
          labelUz: `${String(quantity)} ta`,
          labelRu: `${String(quantity)} шт`,
          quantity,
          markupBps: 2000,
          minMarginTiyin: 500_000n,
          ...data,
        },
        select: { id: true, markupBps: true },
      });
    const second = await add(100, {});
    const third = await add(200, { markupBps: 1000, isActive: false });
    const fixed = await add(300, { markupBps: 700, fixedPriceTiyin: FIXED });
    const seen = [{ id: rows.skuId, markupBps: 1500 }, second, third];
    return { ...rows, seen, fixedId: fixed.id };
  }

  const bound = (seen: readonly Seen[], markupBps = 1000) => ({ markupBps, packages: [...seen] });
  const code = (productId: string, seen: readonly Seen[], markupBps = 1000) =>
    kit.code(owner, {
      action: 'catalog.productMarkup',
      targetId: productId,
      ...bound(seen, markupBps),
    });
  const apply = (who: Session, productId: string, body: object, key: string = randomUUID()) =>
    cat.send(who, 'POST', `products/${productId}/markup`, { reason: REASON, ...body }, key);
  const markups = async (productId: string) =>
    (await t.db().sku.findMany({ where: { productId }, orderBy: { quantity: 'asc' } })).map(
      (sku) => sku.markupBps,
    );

  it('one call changes every formula package; one audit row, one alert; a replay writes nothing', async () => {
    const { productId, seen, fixedId, skuId } = await product();
    const fixedBefore = await t.db().sku.findUniqueOrThrow({ where: { id: fixedId } });
    const key = randomUUID();
    const body = { ...bound(seen), otp: await code(productId, seen) };
    const res = await apply(owner, productId, body, key);
    expect(res.statusCode).toBe(200);
    const done = AdminProductMarkupResponseSchema.parse(dataOf(res));
    const counts = { changedCount: 2, unchangedCount: 1, fixedPriceCount: 1 };
    expect(done).toMatchObject({ ...counts, applied: true });
    expect(await markups(productId)).toEqual([1000, 1000, 1000, 700]);
    // The fixed-price package is the same row to the last column; the margins stay too.
    expect(await t.db().sku.findUniqueOrThrow({ where: { id: fixedId } })).toEqual(fixedBefore);
    const margins = await t
      .db()
      .sku.findMany({ where: { id: { in: [skuId, seen[1]?.id ?? ''] } } });
    expect(margins.map((sku) => sku.minMarginTiyin).sort()).toEqual([0n, 500_000n]);

    const audits = await cat.audits('PRODUCT_MARKUP', productId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      id: done.auditId,
      actorType: 'ADMIN',
      actorId: owner.admin.id,
      targetType: 'Product',
      reason: REASON,
      before: {
        markups: [
          { id: skuId, markupBps: 1500 },
          { id: seen[1]?.id, markupBps: 2000 },
        ],
      },
      after: {
        markupBps: 1000,
        markups: [{ markupBps: 1000 }, { markupBps: 1000 }],
        unchangedCount: 1,
        fixedPriceCount: 1,
        otpVerified: true,
      },
    });
    expect(await kit.alerts('adminAction', done.auditId ?? '')).toBe(1);

    const again = await apply(owner, productId, body, key);
    expect(dataOf(again)).toMatchObject({ ...counts, auditId: done.auditId, applied: false });
    const other = await apply(owner, productId, { ...body, markupBps: 900 }, key);
    expect(other.statusCode).toBe(409);
    expect(errorOf(other).code).toBe('IDEMPOTENCY_CONFLICT');
    expect(await cat.audits('PRODUCT_MARKUP', productId)).toHaveLength(1);
    expect(await kit.alerts('adminAction', done.auditId ?? '')).toBe(1);
  });

  it('OPERATOR and SUPPORT: 404 for the action and for its code; an unknown product: 404', async () => {
    const { productId, seen } = await product();
    for (const role of ['OPERATOR', 'SUPPORT'] as const) {
      const who = await kit.session(role);
      expect((await apply(who, productId, bound(seen))).statusCode).toBe(404);
      const ask = { action: 'catalog.productMarkup', targetId: productId, ...bound(seen) };
      expect((await kit.post(who, 'confirmations', ask, null)).statusCode).toBe(404);
    }
    const ghost = { action: 'catalog.productMarkup', targetId: GHOST, ...bound(seen) };
    expect((await kit.post(owner, 'confirmations', ghost, null)).statusCode).toBe(404);
    expect((await apply(owner, GHOST, bound(seen))).statusCode).toBe(404);
    expect(await markups(productId)).toEqual([1500, 2000, 1000, 700]);
  });

  it('the code is always needed and fits only this product and percent', async () => {
    const one = await product();
    const two = await product();
    const plain = await apply(owner, one.productId, bound(one.seen));
    expect(plain.statusCode).toBe(400);
    expect(errorOf(plain).details).toEqual([{ path: 'otp', code: 'OTP_REQUIRED' }]);

    const percent = await code(one.productId, one.seen, 1000);
    const dearer = await apply(owner, one.productId, { ...bound(one.seen, 2500), otp: percent });
    expect(dearer.statusCode).toBe(422);
    expect(errorOf(dearer).code).toBe('CODE_INVALID');
    const foreign = await code(one.productId, one.seen);
    const other = await apply(owner, two.productId, { ...bound(two.seen), otp: foreign });
    expect(other.statusCode).toBe(422);
    // Nor does a package edit's code open the bulk action.
    const single = await kit.code(owner, {
      action: 'catalog.skuUpdate',
      targetId: one.skuId,
      markupBps: 1000,
    });
    const swapped = await apply(owner, one.productId, { ...bound(one.seen), otp: single });
    expect(swapped.statusCode).toBe(422);
    expect(await markups(one.productId)).toEqual([1500, 2000, 1000, 700]);
    expect(await markups(two.productId)).toEqual([1500, 2000, 1000, 700]);
  });

  it('a stale page is 409 CATALOG_CHANGED: no code for it, and a code taken before saves nothing', async () => {
    const { productId, seen, skuId } = await product();
    const otp = await code(productId, seen);
    const moved = await cat.patch(owner, `skus/${skuId}`, { markupBps: 1700 });
    expect(dataOf(moved)).toMatchObject({ applied: true });

    const late = await apply(owner, productId, { ...bound(seen), otp });
    expect(late.statusCode).toBe(409);
    expect(errorOf(late).code).toBe('CATALOG_CHANGED');
    const ask = { action: 'catalog.productMarkup', targetId: productId, ...bound(seen) };
    const refused = await kit.post(owner, 'confirmations', ask, null);
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused).code).toBe('CATALOG_CHANGED');
    expect(await markups(productId)).toEqual([1700, 2000, 1000, 700]);
    expect(await cat.audits('PRODUCT_MARKUP', productId)).toEqual([]);

    const fresh = seen.map((row) => (row.id === skuId ? { ...row, markupBps: 1700 } : row));
    const done = await apply(owner, productId, {
      ...bound(fresh),
      otp: await code(productId, fresh),
    });
    expect(dataOf(done)).toMatchObject({ changedCount: 2, applied: true });
  });

  it('a code is for one list and one try: the old one fits neither the new list nor a new key', async () => {
    const { productId, seen, skuId } = await product();
    const reprice = async (markupBps: number) => {
      const res = await cat.patch(owner, `skus/${skuId}`, { markupBps });
      expect(dataOf(res)).toMatchObject({ applied: true });
    };
    const old = await code(productId, seen);
    await reprice(1700);
    const fresh = seen.map((row) => (row.id === skuId ? { ...row, markupBps: 1700 } : row));
    const other = await apply(owner, productId, { ...bound(fresh), otp: old });
    expect(other.statusCode).toBe(422);
    expect(errorOf(other).code).toBe('CODE_INVALID');

    // A code whose list went stale: 409, and that spends it. Even with the packages back as they
    // were, the same body under a new key does not pass.
    await reprice(1500);
    const spent = await code(productId, seen);
    await reprice(1700);
    expect((await apply(owner, productId, { ...bound(seen), otp: spent })).statusCode).toBe(409);
    await reprice(1500);
    const again = await apply(owner, productId, { ...bound(seen), otp: spent });
    expect(again.statusCode).toBe(422);
    expect(errorOf(again).code).toBe('CODE_EXPIRED');

    // Nor does the code of a change that was saved.
    const used = await code(productId, seen);
    const done = await apply(owner, productId, { ...bound(seen), otp: used });
    expect(dataOf(done)).toMatchObject({ applied: true });
    expect((await apply(owner, productId, { ...bound(seen), otp: used })).statusCode).toBe(422);
    expect(await cat.audits('PRODUCT_MARKUP', productId)).toHaveLength(1);
  });

  it('a race with another admin’s package edit: never a mix, the loser is told', async () => {
    const { productId, seen, skuId } = await product();
    const rival = await kit.session('OWNER');
    const edit = { markupBps: 4000 };
    const rivalOtp = await kit.code(rival, {
      action: 'catalog.skuUpdate',
      targetId: skuId,
      ...edit,
    });
    const otp = await code(productId, seen);
    const [bulk, single] = await Promise.all([
      apply(owner, productId, { ...bound(seen), otp }),
      cat.send(rival, 'PATCH', `skus/${skuId}`, { ...edit, otp: rivalOtp }),
    ]);
    // The package edit names no state it saw, so it always saves; the bulk one saves only before it.
    expect(single.statusCode).toBe(200);
    expect([200, 409]).toContain(bulk.statusCode);
    const rest = bulk.statusCode === 200 ? 1000 : 2000;
    expect(await markups(productId)).toEqual([4000, rest, 1000, 700]);
    expect(await cat.audits('PRODUCT_MARKUP', productId)).toHaveLength(
      bulk.statusCode === 200 ? 1 : 0,
    );
  });

  it('two bulk changes at once: one saves, the other is 409; the same key twice saves once', async () => {
    const { productId, seen } = await product();
    const [a, b] = [await code(productId, seen, 1100), await code(productId, seen, 1200)];
    const answers = await Promise.all([
      apply(owner, productId, { ...bound(seen, 1100), otp: a }),
      apply(owner, productId, { ...bound(seen, 1200), otp: b }),
    ]);
    expect(answers.map((res) => res.statusCode).sort()).toEqual([200, 409]);
    const won = answers[0].statusCode === 200 ? 1100 : 1200;
    expect(await markups(productId)).toEqual([won, won, won, 700]);

    const now = seen.map((row) => ({ ...row, markupBps: won }));
    const body = { ...bound(now, 1300), otp: await code(productId, now, 1300) };
    const key = randomUUID();
    await Promise.all([apply(owner, productId, body, key), apply(owner, productId, body, key)]);
    const settled = await apply(owner, productId, body, key);
    expect(dataOf(settled)).toMatchObject({ changedCount: 3, applied: false });
    expect(await markups(productId)).toEqual([1300, 1300, 1300, 700]);
    expect(await cat.audits('PRODUCT_MARKUP', productId)).toHaveLength(2);
  });

  it('shape refusals are 400; already at the percent writes nothing', async () => {
    const { productId, seen } = await product();
    const bad = [
      { ...bound(seen), markupBps: 10_001 },
      { ...bound(seen), markupBps: -1 },
      { ...bound(seen), packages: [] },
      { markupBps: 1000 },
      { ...bound(seen), reason: 'qisqa' },
      { ...bound(seen), minMarginTiyin: '0' },
    ];
    for (const body of bad) expect((await apply(owner, productId, body)).statusCode).toBe(400);

    const rows = await cat.product();
    const same = [{ id: rows.skuId, markupBps: 1500 }];
    const otp = await code(rows.productId, same, 1500);
    const noop = await apply(owner, rows.productId, { ...bound(same, 1500), otp });
    expect(dataOf(noop)).toMatchObject({ changedCount: 0, unchangedCount: 1, auditId: null });
    expect(await cat.audits('PRODUCT_MARKUP', rows.productId)).toEqual([]);
  });
});
