import { randomUUID } from 'node:crypto';
import {
  AdminBannerResponseSchema,
  CatalogBannerSchema,
  type AdminBannerResponse,
} from '@repo/shared';
import type { Res } from './admin-e2e.api';
import { useAdminE2e } from './admin-e2e.harness';
import { restoreDefaultBanners } from './admin-banner.e2e-seed';
import { adminWriteKit, dataOf, type Session } from './admin-write.e2e-kit';

// The common set-up of the banner e2e suites (docs/04 «Bannerlar»). Banner rows are made only by
// these suites and the void table, so each test starts with none; the migration's two default
// banners come back at the end, and uploaded pictures are removed.

export const API = '/api/v1/admin';

export const BODY = {
  titleUz: 'E2E: yangi aksiya',
  titleRu: 'E2E: новая акция',
  textUz: 'Faqat bugun',
  textRu: 'Только сегодня',
  button: { textUz: 'Ochish', textRu: 'Открыть', href: '/store/products/telegram-stars' },
  imageSha256: null,
  icon: 'star',
  theme: 'accent',
  sortOrder: 20,
  isActive: true,
} as const;

export function useBannerE2e() {
  const t = useAdminE2e();
  const kit = adminWriteKit(t);
  beforeEach(() => t.db().banner.deleteMany({}));
  t.onClose(async () => {
    await t.db().banner.deleteMany({});
    await restoreDefaultBanners(t.db());
  });
  const shas: string[] = [];
  t.onClose(() => t.db().mediaAsset.deleteMany({ where: { sha256: { in: shas } } }));

  const send = (
    who: Session | null,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: object,
    key: string | null = randomUUID(),
  ): Promise<Res> =>
    t.request(
      method,
      `${API}/${path}`,
      t.spa({
        ...(who === null ? {} : { cookie: who.cookie }),
        ...(key === null || method === 'GET' ? {} : { 'idempotency-key': key }),
      }),
      undefined,
      body,
    );

  const answer = (res: Res): AdminBannerResponse => {
    if (res.statusCode !== 200) throw new Error(`banner ${String(res.statusCode)} ${res.body}`);
    return AdminBannerResponseSchema.parse(dataOf(res));
  };
  const create = async (who: Session, body: object = BODY) =>
    answer(await send(who, 'POST', 'banners', body)).banner.id;
  const audits = (id: string) =>
    t.db().auditLog.findMany({
      where: { targetType: 'Banner', targetId: id },
      orderBy: { createdAt: 'asc' },
    });
  const store = async (locale: 'uz' | 'ru') => {
    const res = await t.request('GET', `/api/v1/catalog/banners?locale=${locale}`);
    expect(res.statusCode).toBe(200);
    return CatalogBannerSchema.array().parse(dataOf(res));
  };
  return { t, kit, shas, send, answer, create, audits, store };
}
