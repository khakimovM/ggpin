import { Injectable } from '@nestjs/common';
import type { Prisma } from '@repo/db';
import { BANNER_MAX_COUNT } from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import { PrismaService } from '../../../infra/prisma/prisma.service';

export const ADMIN_BANNER_SELECT = {
  id: true,
  titleUz: true,
  titleRu: true,
  textUz: true,
  textRu: true,
  buttonTextUz: true,
  buttonTextRu: true,
  href: true,
  imageSha256: true,
  icon: true,
  theme: true,
  sortOrder: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
  image: { select: { mime: true } },
} as const satisfies Prisma.BannerSelect;

export type AdminBannerSource = Prisma.BannerGetPayload<{ select: typeof ADMIN_BANNER_SELECT }>;

/** The columns a create or an edit writes (the whole banner). */
export interface BannerData {
  readonly titleUz: string;
  readonly titleRu: string;
  readonly textUz: string | null;
  readonly textRu: string | null;
  readonly buttonTextUz: string | null;
  readonly buttonTextRu: string | null;
  readonly href: string | null;
  readonly imageSha256: string | null;
  readonly icon: string | null;
  readonly theme: string;
  readonly sortOrder: number;
  readonly isActive: boolean;
}

export interface BannerAudit {
  readonly id: string;
  readonly actorId: string;
  readonly ip: string | null;
  readonly action: string;
  readonly targetId: string;
  readonly before: Prisma.InputJsonObject;
  readonly after: Prisma.InputJsonObject;
  readonly reason: string | undefined;
}

/** The slice of the repository the services use (unit tests give an in-memory one). */
export type BannerStore = Pick<
  AdminBannerRepository,
  | 'transaction'
  | 'client'
  | 'lock'
  | 'lockCreates'
  | 'find'
  | 'list'
  | 'count'
  | 'mediaExists'
  | 'mediaMime'
  | 'create'
  | 'update'
  | 'delete'
  | 'createAudit'
>;

// One lock for every create: the BANNER_MAX_COUNT count is read under it, so two parallel creates
// cannot both pass at count 19.
const CREATE_LOCK_KEY = 'ggpin:banner-create';

/** The admin side of the store banners (docs/04 «Bannerlar»). Every edit locks its row first. */
@Injectable()
export class AdminBannerRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.prisma.client.$transaction(fn);
  }

  client(): Db {
    return this.prisma.client;
  }

  /** `FOR UPDATE`: an edit and a delete of one banner run one after the other. */
  async lock(tx: Db, id: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "Banner" WHERE "id" = ${id} FOR UPDATE`;
    return rows.length > 0;
  }

  async lockCreates(tx: Db): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${CREATE_LOCK_KEY}))`;
  }

  find(db: Db, id: string): Promise<AdminBannerSource | null> {
    return db.banner.findUnique({ where: { id }, select: ADMIN_BANNER_SELECT });
  }

  /** Every banner (there are at most BANNER_MAX_COUNT), in the store's order. */
  list(db: Db): Promise<AdminBannerSource[]> {
    return db.banner.findMany({
      orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      take: BANNER_MAX_COUNT,
      select: ADMIN_BANNER_SELECT,
    });
  }

  count(tx: Db): Promise<number> {
    return tx.banner.count();
  }

  /** The stored type of an uploaded picture, or null when it is not (or no longer) there. */
  async mediaMime(db: Db, sha256: string): Promise<string | null> {
    const row = await db.mediaAsset.findUnique({ where: { sha256 }, select: { mime: true } });
    return row?.mime ?? null;
  }

  async mediaExists(db: Db, sha256: string): Promise<boolean> {
    const row = await db.mediaAsset.findUnique({ where: { sha256 }, select: { id: true } });
    return row !== null;
  }

  async create(tx: Db, data: BannerData): Promise<string> {
    const row = await tx.banner.create({ data, select: { id: true } });
    return row.id;
  }

  async update(tx: Db, id: string, data: BannerData): Promise<void> {
    await tx.banner.update({ where: { id }, data, select: { id: true } });
  }

  async delete(tx: Db, id: string): Promise<void> {
    await tx.banner.delete({ where: { id }, select: { id: true } });
  }

  async createAudit(tx: Db, data: BannerAudit): Promise<void> {
    const { reason, ...rest } = data;
    await tx.auditLog.create({
      data: {
        ...rest,
        actorType: 'ADMIN',
        targetType: 'Banner',
        ...(reason === undefined ? {} : { reason }),
      },
      select: { id: true },
    });
  }
}
