import type { AdminProductMarkupBody } from '@repo/shared';
import type { AdminActor } from '../../../../common/admin/audit-actor';
import type { Db } from '../../../../infra/prisma/db';
import type { MarkupStore } from '../admin-catalog-markup.repository';
import { AdminCatalogMarkupService } from '../admin-catalog-markup.service';
import { FakeAlerts, FakeCatalogRepo, IDS, ownerActor } from './catalog-write.fake';
import { refusal } from './catalog-write.setup';

// One markup for a product's formula packages: the lock first, exactly the packages seen, one
// UPDATE, one audit row and one alert; packages with a fixed price are never touched.

const SKU3 = 'cmsku000000000000000000003';
const reason = 'O‘yinlar ustamasi 10 foiz';
const seen = [
  { id: IDS.sku, markupBps: 1500 },
  { id: IDS.sku2, markupBps: 1500 },
];
const body: AdminProductMarkupBody = { markupBps: 1000, packages: seen, reason };

class FakeMarkups implements MarkupStore {
  /** Set to lose a row (what a write outside the lock would look like). */
  lost = 0;

  constructor(private readonly repo: FakeCatalogRepo) {}

  setMarkup(_tx: Db, _productId: string, ids: readonly string[], markupBps: number) {
    this.repo.calls.push('setMarkup');
    this.repo.skus = this.repo.skus.map((row) =>
      ids.includes(row.id) && row.fixedPriceTiyin === null ? { ...row, markupBps } : row,
    );
    return Promise.resolve(ids.length - this.lost);
  }
}

function setup() {
  const fake = new FakeCatalogRepo();
  const alerts = new FakeAlerts(fake.calls);
  const markups = new FakeMarkups(fake);
  const clock = { now: () => new Date('2026-11-22T10:00:00.000Z') };
  const service = new AdminCatalogMarkupService(fake, markups, alerts, clock);
  const actor: AdminActor = { ...ownerActor(), permission: 'catalog.productMarkup' };
  return { fake, alerts, markups, service, actor };
}

describe('AdminCatalogMarkupService', () => {
  it('changes every formula package in one write, one audit row and one alert after the commit', async () => {
    const { fake, alerts, service, actor } = setup();
    const [first] = fake.skus;
    if (first === undefined) throw new Error('fixture');
    fake.skus.push({ ...first, id: SKU3, labelUz: 'Qatʼiy', fixedPriceTiyin: 1_300_000n });
    const done = await service.apply(actor, IDS.product, body);
    expect(done).toMatchObject({
      changedCount: 2,
      unchangedCount: 0,
      fixedPriceCount: 1,
      auditId: IDS.audit,
      applied: true,
    });
    expect(done.product.skus.map((sku) => [sku.id, sku.markupBps])).toEqual([
      [IDS.sku, 1000],
      [IDS.sku2, 1000],
      [SKU3, 1500],
    ]);
    expect(fake.calls).toEqual(['begin', 'lockProduct', 'setMarkup', 'audit', 'commit', 'alert']);
    expect(alerts.raised).toEqual([IDS.audit]);
    expect(fake.audits).toHaveLength(1);
    expect(fake.audits[0]).toMatchObject({
      action: 'PRODUCT_MARKUP',
      targetType: 'Product',
      targetId: IDS.product,
      reason,
      before: {
        nameUz: 'Yulduzlar',
        markups: [
          { id: IDS.sku, labelUz: '50 ta', markupBps: 1500 },
          { id: IDS.sku2, labelUz: '100 ta', markupBps: 1500 },
        ],
      },
      after: {
        nameUz: 'Yulduzlar',
        markupBps: 1000,
        markups: [
          { id: IDS.sku, labelUz: '50 ta', markupBps: 1000 },
          { id: IDS.sku2, labelUz: '100 ta', markupBps: 1000 },
        ],
        unchangedCount: 0,
        fixedPriceCount: 1,
        otpVerified: true,
      },
    });
  });

  it('only the packages that differ are written and audited; the rest are counted', async () => {
    const { fake, service, actor } = setup();
    fake.skus = fake.skus.map((row) => (row.id === IDS.sku ? { ...row, markupBps: 1000 } : row));
    const packages = [{ id: IDS.sku, markupBps: 1000 }, seen[1]].flatMap((p) => (p ? [p] : []));
    const done = await service.apply(actor, IDS.product, { ...body, packages });
    expect(done).toMatchObject({ changedCount: 1, unchangedCount: 1, applied: true });
    expect(fake.audits[0]?.before).toEqual({
      nameUz: 'Yulduzlar',
      markups: [{ id: IDS.sku2, labelUz: '100 ta', markupBps: 1500 }],
    });
  });

  it('all at the asked markup already: nothing is written, no alert', async () => {
    const { fake, alerts, service, actor } = setup();
    const done = await service.apply(actor, IDS.product, { ...body, markupBps: 1500 });
    expect(done).toMatchObject({
      changedCount: 0,
      unchangedCount: 2,
      auditId: null,
      applied: false,
    });
    expect(fake.calls).not.toContain('setMarkup');
    expect(fake.audits).toEqual([]);
    expect(alerts.raised).toEqual([]);
  });

  it.each([
    [
      'a repriced package',
      [
        { id: IDS.sku, markupBps: 1400 },
        { id: IDS.sku2, markupBps: 1500 },
      ],
    ],
    ['a missing package', [{ id: IDS.sku, markupBps: 1500 }]],
    ['an unknown package', [...seen, { id: SKU3, markupBps: 1500 }]],
  ])('%s: CATALOG_CHANGED, nothing written', async (_name, packages) => {
    const { fake, alerts, service, actor } = setup();
    const out = await refusal(service.apply(actor, IDS.product, { ...body, packages }));
    expect(out.code).toBe('CATALOG_CHANGED');
    expect(fake.calls).toEqual(['begin', 'lockProduct']);
    expect(alerts.raised).toEqual([]);
  });

  it('a package given a fixed price meanwhile: CATALOG_CHANGED', async () => {
    const { fake, service, actor } = setup();
    fake.skus = fake.skus.map((row) =>
      row.id === IDS.sku2 ? { ...row, fixedPriceTiyin: 1_300_000n } : row,
    );
    expect((await refusal(service.apply(actor, IDS.product, body))).code).toBe('CATALOG_CHANGED');
  });

  it('no code: OTP_REQUIRED; a demoted admin or an unknown product: NOT_FOUND', async () => {
    const codeless = setup();
    const { stepUp: _stepUp, ...noCode } = codeless.actor;
    const out = await refusal(codeless.service.apply(noCode, IDS.product, body));
    expect(out.details).toEqual({ field: 'otp', reason: 'OTP_REQUIRED' });
    expect(codeless.fake.calls).not.toContain('setMarkup');

    const demoted = setup();
    demoted.fake.admin = { role: 'OPERATOR', isActive: true };
    expect((await refusal(demoted.service.apply(demoted.actor, IDS.product, body))).code).toBe(
      'NOT_FOUND',
    );
    const ghost = setup();
    expect((await refusal(ghost.service.apply(ghost.actor, IDS.other, body))).code).toBe(
      'NOT_FOUND',
    );
  });

  it('a markup outside 0..10 000 is refused before any transaction', async () => {
    const { fake, service, actor } = setup();
    for (const markupBps of [-1, 10_001, 0.5]) {
      const out = await refusal(service.apply(actor, IDS.product, { ...body, markupBps }));
      expect(out.details).toEqual({ field: 'markupBps', reason: 'INVALID' });
    }
    expect(fake.calls).toEqual([]);
  });

  it('fewer rows written than planned: an error before the commit, no audit, no alert', async () => {
    const { fake, alerts, markups, service, actor } = setup();
    markups.lost = 1;
    expect((await refusal(service.apply(actor, IDS.product, body))).code).toBe('INTERNAL_ERROR');
    expect(fake.calls).not.toContain('commit');
    expect(fake.audits).toEqual([]);
    expect(alerts.raised).toEqual([]);
  });
});
