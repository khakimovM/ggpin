import { BANNER_MAX_COUNT } from '@repo/shared';
import type { Clock } from '../../../../common/clock/clock';
import { AppError } from '../../../../common/exceptions/app-error';
import { IDS, ownerActor } from '../../catalog/__tests__/catalog-write.fake';
import { AdminBannerReadService } from '../admin-banner-read.service';
import { AdminBannerWriteService } from '../admin-banner-write.service';
import { bannerData } from '../admin-banner.mapper';
import { BODY, FakeBannerStore, NOW, SHA_KNOWN } from './banner-store.fake';

const clock: Clock = { now: () => NOW };

function setup() {
  const fake = new FakeBannerStore();
  const reads = new AdminBannerReadService(fake);
  return { fake, service: new AdminBannerWriteService(fake, reads, clock) };
}

async function refusal(work: Promise<unknown>): Promise<{ code: string; details: unknown }> {
  try {
    await work;
  } catch (error) {
    if (error instanceof AppError) return { code: error.code, details: error.details };
    throw error;
  }
  throw new Error('expected a refusal');
}

const ID = 'cmbannerexisting000000001';

describe('AdminBannerWriteService', () => {
  it('create: under the create lock, the row and its audit row (id = the key’s) in one transaction', async () => {
    const { fake, service } = setup();
    const done = await service.create(ownerActor(), { ...BODY, reason: '  Yangi aksiya banneri ' });
    expect(done).toMatchObject({ auditId: IDS.audit, applied: true });
    expect(done.banner).toMatchObject({
      titleUz: 'Yangi aksiya',
      button: { textUz: 'Ochish', textRu: 'Открыть', href: '/store' },
      icon: 'star',
      theme: 'accent',
      sortOrder: 5,
      isActive: true,
      image: null,
    });
    expect(fake.calls).toEqual(['begin', 'lockCreates', 'write', 'audit', 'commit']);
    expect(fake.audits[0]).toMatchObject({
      id: IDS.audit,
      actorId: IDS.admin,
      action: 'BANNER_CREATE',
      targetId: done.banner.id,
      before: {},
      after: {
        bannerId: done.banner.id,
        titleUz: 'Yangi aksiya',
        href: '/store',
        adminRole: 'OWNER',
        sessionId: IDS.session,
      },
      reason: 'Yangi aksiya banneri',
    });
  });

  it('create: BANNER_LIMIT at BANNER_MAX_COUNT banners, nothing written', async () => {
    const { fake, service } = setup();
    for (let i = 0; i < BANNER_MAX_COUNT; i += 1) fake.seed(`b${String(i)}`, bannerData(BODY));
    const out = await refusal(service.create(ownerActor(), BODY));
    expect(out).toEqual({
      code: 'VALIDATION_ERROR',
      details: { field: 'banner', reason: 'BANNER_LIMIT' },
    });
    expect(fake.audits).toEqual([]);
    expect(fake.rows.size).toBe(BANNER_MAX_COUNT);
  });

  it('a picture must be uploaded (MEDIA_NOT_FOUND); a known one shows as its /media/ path', async () => {
    const { fake, service } = setup();
    const missing = await refusal(
      service.create(ownerActor(), { ...BODY, imageSha256: 'd'.repeat(64) }),
    );
    expect(missing.details).toEqual({ field: 'imageSha256', reason: 'MEDIA_NOT_FOUND' });
    expect(fake.rows.size).toBe(0);
    const done = await service.create(ownerActor(), { ...BODY, imageSha256: SHA_KNOWN });
    expect(done.banner.image).toEqual({
      sha256: SHA_KNOWN,
      mime: 'image/png',
      url: `/media/${SHA_KNOWN}.png`,
    });
  });

  it('update: the whole banner replaced, before and after in the audit row', async () => {
    const { fake, service } = setup();
    fake.seed(ID, bannerData(BODY));
    const done = await service.update(ownerActor(), ID, {
      ...BODY,
      isActive: false,
      button: null,
      textUz: null,
      textRu: null,
    });
    expect(done).toMatchObject({ auditId: IDS.audit, applied: true });
    expect(done.banner).toMatchObject({ isActive: false, button: null, textUz: null });
    expect(fake.calls).toEqual(['begin', 'lock', 'write', 'audit', 'commit']);
    expect(fake.audits[0]).toMatchObject({
      action: 'BANNER_UPDATE',
      targetId: ID,
      before: { isActive: true, href: '/store', textUz: 'Faqat bugun' },
      after: { isActive: false, href: null, textUz: null },
    });
  });

  it('update: the same body is a no-op (auditId null, applied false, nothing written)', async () => {
    const { fake, service } = setup();
    fake.seed(ID, bannerData(BODY));
    const done = await service.update(ownerActor(), ID, { ...BODY, reason: 'tekshiruv uchun' });
    expect(done).toMatchObject({ auditId: null, applied: false });
    expect(fake.calls).not.toContain('write');
    expect(fake.audits).toEqual([]);
  });

  it('update: an unknown id or a new unknown picture is refused, nothing written', async () => {
    const { fake, service } = setup();
    expect((await refusal(service.update(ownerActor(), ID, BODY))).code).toBe('NOT_FOUND');
    fake.seed(ID, bannerData(BODY));
    const out = await refusal(
      service.update(ownerActor(), ID, { ...BODY, imageSha256: 'e'.repeat(64) }),
    );
    expect(out.details).toEqual({ field: 'imageSha256', reason: 'MEDIA_NOT_FOUND' });
    expect(fake.rows.get(ID)?.imageSha256).toBeNull();
    expect(fake.audits).toEqual([]);
  });

  it('delete: the row goes, the audit row keeps the whole banner as before', async () => {
    const { fake, service } = setup();
    fake.seed(ID, bannerData(BODY));
    const done = await service.delete(ownerActor(), ID, undefined);
    expect(done).toEqual({ id: ID, auditId: IDS.audit, applied: true });
    expect(fake.rows.has(ID)).toBe(false);
    expect(fake.calls).toEqual(['begin', 'lock', 'delete', 'audit', 'commit']);
    expect(fake.audits[0]).toMatchObject({
      action: 'BANNER_DELETE',
      targetId: ID,
      before: { titleUz: 'Yangi aksiya', theme: 'accent', sortOrder: 5 },
      after: { adminRole: 'OWNER' },
    });
    expect((await refusal(service.delete(ownerActor(), ID, undefined))).code).toBe('NOT_FOUND');
  });

  it('an admin no longer OWNER (re-read in the tx) is refused 404 and nothing is written', async () => {
    const { fake, service } = setup();
    fake.seed(ID, bannerData(BODY));
    fake.admin = { role: 'OPERATOR', isActive: true };
    expect((await refusal(service.create(ownerActor(), BODY))).code).toBe('NOT_FOUND');
    expect((await refusal(service.delete(ownerActor(), ID, undefined))).code).toBe('NOT_FOUND');
    expect(fake.rows.size).toBe(1);
    expect(fake.audits).toEqual([]);
  });
});
