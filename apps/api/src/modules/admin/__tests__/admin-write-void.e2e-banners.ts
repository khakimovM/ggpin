import type { AdminKeyedWritePermission } from '@repo/shared';
import type { AdminE2e } from './admin-e2e.api';
import type { LiveBuilder } from './admin-write-void.e2e-live';

// The void table's rows and live calls for the three store banner writes (docs/04 «Bannerlar»).
// Every banner the table makes has a title starting with BANNER_PREFIX; they go at the end.

export const BANNER_PREFIX = 'Void jadvali banner';

export const BANNER_BODY = {
  titleUz: BANNER_PREFIX,
  titleRu: 'Баннер таблицы отмены',
  textUz: null,
  textRu: null,
  button: null,
  imageSha256: null,
  icon: null,
  theme: 'soft',
  sortOrder: 9000,
  isActive: false,
} as const;

type Db = ReturnType<AdminE2e['db']>;

/** A banner made in the database (inactive: the store never shows it). */
export async function bannerRow(db: Db): Promise<string> {
  const row = await db.banner.create({
    data: {
      titleUz: `${BANNER_PREFIX} ${String(Date.now())}`,
      titleRu: BANNER_BODY.titleRu,
      theme: BANNER_BODY.theme,
      sortOrder: BANNER_BODY.sortOrder,
      isActive: false,
    },
    select: { id: true },
  });
  return row.id;
}

export function voidBannerCalls(
  t: AdminE2e,
): Partial<Record<AdminKeyedWritePermission, LiveBuilder>> {
  const db = () => t.db();
  t.onClose(async () => {
    await db().banner.deleteMany({ where: { titleUz: { startsWith: BANNER_PREFIX } } });
  });
  return {
    'banners.create': () =>
      Promise.resolve({
        targets: {},
        body: BANNER_BODY,
        extra: () => db().banner.count({ where: { titleUz: { startsWith: BANNER_PREFIX } } }),
      }),
    'banners.update': async () => ({
      targets: { bannerId: await bannerRow(db()) },
      body: { ...BANNER_BODY, titleUz: `${BANNER_PREFIX} tahriri` },
    }),
    'banners.delete': async () => ({
      targets: { bannerId: await bannerRow(db()) },
      body: {},
    }),
  };
}
