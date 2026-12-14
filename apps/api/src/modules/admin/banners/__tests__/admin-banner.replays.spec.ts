import { AppError } from '../../../../common/exceptions/app-error';
import type { AdminAuditRow } from '../../write/admin-write.repository';
import { auditBanner, bannerData } from '../admin-banner.mapper';
import { AdminBannerReplays } from '../admin-banner.replays';
import { BODY, FakeBannerStore, SHA_KNOWN } from './banner-store.fake';

// A replayed banner create/edit (docs/04 «Idempotency-Key»): never a 4xx after a commit, also when
// the banner was deleted since (PR #73 review, item 7).

const ID = 'cmbannerreplay00000000001';
const AT = new Date('2026-12-14T09:00:00.000Z');

const auditRow = (after: unknown): AdminAuditRow => ({
  id: 'cmauditreplay000000000001',
  actorType: 'ADMIN',
  actorId: 'cmadmin0000000000000001',
  action: 'BANNER_CREATE',
  targetId: ID,
  after: after as AdminAuditRow['after'],
  createdAt: AT,
});

const written = (extra: Record<string, unknown> = {}) => ({
  bannerId: ID,
  ...auditBanner(bannerData(BODY)),
  adminRole: 'OWNER',
  ...extra,
});

describe('AdminBannerReplays', () => {
  it('the banner still there: answered as it is now', async () => {
    const fake = new FakeBannerStore();
    fake.seed(ID, { ...bannerData(BODY), sortOrder: 9 });
    const answer = await new AdminBannerReplays(fake).answer(auditRow(written()));
    expect(answer).toMatchObject({
      auditId: 'cmauditreplay000000000001',
      applied: false,
      banner: { id: ID, sortOrder: 9 },
    });
  });

  it('the banner deleted since: rebuilt from the audit row, never a 404', async () => {
    const answer = await new AdminBannerReplays(new FakeBannerStore()).answer(auditRow(written()));
    expect(answer).toEqual({
      auditId: 'cmauditreplay000000000001',
      applied: false,
      banner: {
        id: ID,
        titleUz: BODY.titleUz,
        titleRu: BODY.titleRu,
        textUz: BODY.textUz,
        textRu: BODY.textRu,
        button: BODY.button,
        image: null,
        icon: BODY.icon,
        theme: BODY.theme,
        sortOrder: BODY.sortOrder,
        isActive: true,
        createdAt: AT.toISOString(),
        updatedAt: AT.toISOString(),
      },
    });
  });

  it('a picture is rebuilt while its upload exists, left out when it is gone', async () => {
    const fake = new FakeBannerStore();
    const replays = new AdminBannerReplays(fake);
    const withPicture = await replays.answer(auditRow(written({ imageSha256: SHA_KNOWN })));
    expect(withPicture.banner.image).toEqual({
      sha256: SHA_KNOWN,
      mime: 'image/png',
      url: `/media/${SHA_KNOWN}.png`,
    });
    const gone = await replays.answer(auditRow(written({ imageSha256: 'd'.repeat(64) })));
    expect(gone.banner.image).toBeNull();
  });

  it('an audit row without the banner columns is an internal error', async () => {
    const replays = new AdminBannerReplays(new FakeBannerStore());
    await expect(replays.answer(auditRow({ bannerId: ID }))).rejects.toBeInstanceOf(AppError);
    await expect(replays.answer(auditRow(null))).rejects.toBeInstanceOf(AppError);
  });
});
