import { catalogKit } from './admin-catalog-write.e2e-kit';
import { useAdminE2e } from './admin-e2e.harness';
import { heldTransaction, waitForLockWaiter } from './admin-e2e.locks';
import { adminWriteKit, dataOf, errorOf, type Session } from './admin-write.e2e-kit';

// D-107 (5) on the real database: a product goes on sale only with an enabled route, and the check
// holds against a route switched off at the same moment (both writes take the Product lock).
const t = useAdminE2e();
const kit = adminWriteKit(t);
const cat = catalogKit(t, kit);

describe('switching a product on needs an enabled route (D-107)', () => {
  let owner: Session;
  beforeEach(async () => {
    owner = await kit.session('OWNER');
  });

  const isActive = async (id: string): Promise<boolean> =>
    (await t.db().product.findUniqueOrThrow({ where: { id } })).isActive;
  const setRoute = (id: string, isEnabled: boolean) =>
    t.db().productRoute.update({ where: { id }, data: { isEnabled } });

  it('400 ROUTE_REQUIRED without one, nothing written; on, with one audit row, once it is enabled', async () => {
    const { productId, routeId } = await cat.product();
    await setRoute(routeId, false);
    const refused = await cat.patch(owner, `products/${productId}`, { isActive: true });
    expect(refused.statusCode).toBe(400);
    expect(errorOf(refused)).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: [{ path: 'isActive', code: 'ROUTE_REQUIRED' }],
    });
    expect(await isActive(productId)).toBe(false);
    expect(await cat.audits('PRODUCT_UPDATE', productId)).toHaveLength(0);

    const enabled = await cat.patch(owner, `routes/${routeId}`, { isEnabled: true });
    expect(enabled.statusCode).toBe(200);
    const on = await cat.patch(owner, `products/${productId}`, { isActive: true });
    expect(dataOf(on)).toMatchObject({ applied: true, product: { isActive: true } });
    const audits = await cat.audits('PRODUCT_UPDATE', productId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ before: { isActive: false }, after: { isActive: true } });
  });

  it('an active product whose routes are all off is still edited', async () => {
    const { productId, routeId } = await cat.product({ isActive: true });
    await setRoute(routeId, false);
    const body = { isActive: true, helpUz: 'Yangi matn' };
    const edited = await cat.patch(owner, `products/${productId}`, body);
    expect(dataOf(edited)).toMatchObject({ applied: true, product: { helpUz: 'Yangi matn' } });
  });

  it('waits for a route write holding the Product lock, then sees the route is off', async () => {
    const { productId, routeId } = await cat.product();
    const held = await heldTransaction(t.db(), async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Product" WHERE "id" = ${productId} FOR NO KEY UPDATE`;
      await tx.productRoute.update({ where: { id: routeId }, data: { isEnabled: false } });
    });
    let finished = false;
    const switching = cat.patch(owner, `products/${productId}`, { isActive: true }).then((res) => {
      finished = true;
      return res;
    });
    const waited = await waitForLockWaiter(
      t.db(),
      '%FROM "Product"%FOR NO KEY UPDATE%',
      () => finished,
    );
    await held.commit();
    const res = await switching;
    expect(waited).toBe(true);
    expect(errorOf(res).details).toEqual([{ path: 'isActive', code: 'ROUTE_REQUIRED' }]);
    expect(await isActive(productId)).toBe(false);
  });
});
