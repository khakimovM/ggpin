import { IDS, ownerActor } from './catalog-write.fake';
import { pkg, refusal, setup } from './catalog-write.setup';

// D-87 (5): the owner's fixed package price on the catalog writes. OWNER only (the role gate is the
// controller's, proved in the e2e), no step-up code; bounds checked again in the service.
describe('AdminCatalogWriteService: fixed package price (D-87)', () => {
  it('setting a fixed price is diffed, audited (bigint as string) and raises the owners’ alert', async () => {
    const { fake, alerts, service } = setup();
    const done = await service.updateSku(ownerActor(), IDS.sku, { fixedPriceTiyin: '1500000' });
    expect(done).toMatchObject({
      auditId: IDS.audit,
      applied: true,
      sku: { id: IDS.sku, fixedPriceTiyin: '1500000' },
    });
    expect(fake.audits[0]).toMatchObject({
      action: 'SKU_UPDATE',
      targetType: 'Sku',
      targetId: IDS.sku,
      before: { fixedPriceTiyin: null },
      after: { fixedPriceTiyin: '1500000' },
    });
    expect(Object.keys(fake.audits[0]?.before ?? {})).toEqual(['fixedPriceTiyin']);
    expect(fake.skus.find((row) => row.id === IDS.sku)?.fixedPriceTiyin).toBe(1_500_000n);
    expect(alerts.raised).toEqual([IDS.audit]);
    expect(fake.calls.slice(-2)).toEqual(['commit', 'alert']);
  });

  it('null removes it (audited, alerted); the same value again is a no-op without an alert', async () => {
    const { fake, alerts, service } = setup();
    fake.skus = fake.skus.map((row) =>
      row.id === IDS.sku ? { ...row, fixedPriceTiyin: 990_000n } : row,
    );
    const same = await service.updateSku(ownerActor(), IDS.sku, { fixedPriceTiyin: '990000' });
    expect(same).toMatchObject({ auditId: null, applied: false });
    expect(alerts.raised).toEqual([]);

    const cleared = await service.updateSku(ownerActor(), IDS.sku, { fixedPriceTiyin: null });
    expect(cleared).toMatchObject({ applied: true, sku: { fixedPriceTiyin: null } });
    expect(fake.audits[0]).toMatchObject({
      before: { fixedPriceTiyin: '990000' },
      after: { fixedPriceTiyin: null },
    });
    expect(alerts.raised).toEqual([IDS.audit]);

    const again = await service.updateSku(ownerActor(), IDS.sku, { fixedPriceTiyin: null });
    expect(again).toMatchObject({ auditId: null, applied: false });
    expect(alerts.raised).toHaveLength(1);
  });

  it('a new package takes a fixed price (audited whole) or none (null)', async () => {
    const { fake, service } = setup();
    const fixed = await service.createSku(ownerActor(), IDS.product, {
      ...pkg,
      fixedPriceTiyin: '700000',
    });
    expect(fixed.sku.fixedPriceTiyin).toBe('700000');
    expect(fake.audits[0]?.after).toMatchObject({ fixedPriceTiyin: '700000' });
    const formula = setup();
    const plain = await formula.service.createSku(ownerActor(), IDS.product, pkg);
    expect(plain.sku.fixedPriceTiyin).toBeNull();
    expect(formula.fake.audits[0]?.after).toMatchObject({ fixedPriceTiyin: null });
  });

  it('a price below cost is saved: the store refuses to sell it, the panel warns', async () => {
    // The write knows no cost; 1 so'm is a valid fixed price.
    const { service } = setup();
    const done = await service.updateSku(ownerActor(), IDS.sku, { fixedPriceTiyin: '100' });
    expect(done).toMatchObject({ applied: true, sku: { fixedPriceTiyin: '100' } });
  });

  it('bounds are checked again in the service (fail closed), before any transaction', async () => {
    const { fake, service } = setup();
    for (const fixedPriceTiyin of ['0', '150', '10000000100']) {
      const update = await refusal(service.updateSku(ownerActor(), IDS.sku, { fixedPriceTiyin }));
      expect(update).toEqual({
        code: 'VALIDATION_ERROR',
        details: { field: 'fixedPriceTiyin', reason: 'INVALID' },
      });
      const create = await refusal(
        service.createSku(ownerActor(), IDS.product, { ...pkg, fixedPriceTiyin }),
      );
      expect(create.details).toEqual({ field: 'fixedPriceTiyin', reason: 'INVALID' });
    }
    expect(fake.calls).toEqual([]);
  });

  describe('SA L-2: a new quantity must say the fixed price again', () => {
    const withFixed = () => {
      const ctx = setup();
      ctx.fake.skus = ctx.fake.skus.map((row) =>
        row.id === IDS.sku ? { ...row, fixedPriceTiyin: 990_000n } : row,
      );
      return ctx;
    };

    it('quantity alone on a fixed-price package: 400 REQUIRED, nothing written', async () => {
      const { fake, alerts, service } = withFixed();
      const out = await refusal(service.updateSku(ownerActor(), IDS.sku, { quantity: 60 }));
      expect(out).toEqual({
        code: 'VALIDATION_ERROR',
        details: { field: 'fixedPriceTiyin', reason: 'REQUIRED' },
      });
      expect(fake.audits).toEqual([]);
      expect(fake.skus.find((row) => row.id === IDS.sku)?.quantity).toBe(50);
      expect(alerts.raised).toEqual([]);
    });

    it('restating the same price, a new one or null lets the quantity change', async () => {
      const same = withFixed();
      const kept = await same.service.updateSku(ownerActor(), IDS.sku, {
        quantity: 60,
        fixedPriceTiyin: '990000',
      });
      expect(kept).toMatchObject({
        applied: true,
        sku: { quantity: 60, fixedPriceTiyin: '990000' },
      });
      // The price did not change, so only the quantity is audited.
      expect(same.fake.audits[0]?.before).toEqual({ quantity: 50 });
      // SA I-8: the price confirmed for the new size is in the audit row all the same.
      expect(same.fake.audits[0]?.after).toMatchObject({
        quantity: 60,
        fixedPriceConfirmedTiyin: '990000',
      });
      expect(same.fake.audits[0]?.after).not.toHaveProperty('fixedPriceTiyin');

      const dropped = withFixed();
      const cleared = await dropped.service.updateSku(ownerActor(), IDS.sku, {
        quantity: 70,
        fixedPriceTiyin: null,
      });
      expect(cleared).toMatchObject({ sku: { quantity: 70, fixedPriceTiyin: null } });
    });

    it('no fixed price, or the same quantity: nothing more is asked', async () => {
      const { service } = setup();
      expect((await service.updateSku(ownerActor(), IDS.sku, { quantity: 60 })).applied).toBe(true);
      const fixed = withFixed();
      const label = await fixed.service.updateSku(ownerActor(), IDS.sku, {
        quantity: 50,
        labelUz: 'Yangi nom',
      });
      expect(label.applied).toBe(true);
    });
  });
});
