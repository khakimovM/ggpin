import { IDS, ownerActor } from './catalog-write.fake';
import { refusal, setup } from './catalog-write.setup';

// D-107 (5): a product is switched on only with an enabled route, checked and written in one
// transaction under the Product lock. An active product stays editable whatever its routes are.
const REFUSED = {
  code: 'VALIDATION_ERROR',
  details: { field: 'isActive', reason: 'ROUTE_REQUIRED' },
};

function inactive(routes: 'none' | 'disabled' | 'enabled') {
  const made = setup();
  made.fake.productRow = { ...made.fake.productRow, isActive: false };
  made.fake.routes =
    routes === 'none'
      ? []
      : made.fake.routes.map((route) => ({ ...route, isEnabled: routes === 'enabled' }));
  return made;
}

describe('switching a product on needs an enabled route (D-107)', () => {
  it.each(['none', 'disabled'] as const)(
    'routes: %s: ROUTE_REQUIRED, and nothing is written, audited or announced',
    async (routes) => {
      const { fake, alerts, service } = inactive(routes);
      const body = { isActive: true, nameUz: 'Yangi nom' };
      expect(await refusal(service.updateProduct(ownerActor(), IDS.product, body))).toEqual(
        REFUSED,
      );
      expect(fake.calls).toEqual(['begin', 'lockProduct']);
      expect([fake.audits, alerts.raised]).toEqual([[], []]);
      expect(fake.productRow.isActive).toBe(false);
    },
  );

  it('with an enabled route: switched on, audited and announced', async () => {
    const { fake, alerts, service } = inactive('enabled');
    const done = await service.updateProduct(ownerActor(), IDS.product, { isActive: true });
    expect(done).toMatchObject({ applied: true, product: { isActive: true } });
    expect(fake.calls).toEqual(['begin', 'lockProduct', 'write', 'audit', 'commit', 'alert']);
    expect(fake.audits).toHaveLength(1);
    expect(fake.audits[0]).toMatchObject({
      action: 'PRODUCT_UPDATE',
      targetId: IDS.product,
      before: { isActive: false },
      after: { isActive: true },
    });
    expect(alerts.raised).toEqual([IDS.audit]);
  });

  it('an active product without an enabled route: texts are edited, also with isActive: true', async () => {
    const { fake, service } = setup();
    fake.routes = fake.routes.map((route) => ({ ...route, isEnabled: false }));
    const body = { isActive: true, nameUz: 'Yulduzlar 2' };
    const done = await service.updateProduct(ownerActor(), IDS.product, body);
    expect(done).toMatchObject({ applied: true, product: { nameUz: 'Yulduzlar 2' } });
    expect(fake.audits[0]?.after).not.toHaveProperty('isActive');
  });

  it('switching off, and editing a product that stays off, need no route', async () => {
    const off = setup();
    off.fake.routes = [];
    const result = await off.service.updateProduct(ownerActor(), IDS.product, { isActive: false });
    expect(result.applied).toBe(true);
    const edited = inactive('none');
    const text = await edited.service.updateProduct(ownerActor(), IDS.product, { nameUz: 'X' });
    expect(text).toMatchObject({ applied: true, product: { isActive: false } });
  });
});
