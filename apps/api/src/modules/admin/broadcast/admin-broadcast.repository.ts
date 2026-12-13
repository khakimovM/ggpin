import { Injectable } from '@nestjs/common';
import type { Prisma } from '@repo/db';
import type { AdminBroadcastListQuery, BroadcastStatus } from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import { PrismaService } from '../../../infra/prisma/prisma.service';

export const ADMIN_BROADCAST_SELECT = {
  id: true,
  status: true,
  textUz: true,
  textRu: true,
  buttonTextUz: true,
  buttonTextRu: true,
  buttonUrl: true,
  audience: true,
  imageSha256: true,
  sentCount: true,
  failCount: true,
  blockedCount: true,
  testSentAt: true,
  startedAt: true,
  finishedAt: true,
  createdAt: true,
  updatedAt: true,
  image: { select: { mime: true } },
  createdBy: { select: { id: true, name: true } },
} as const satisfies Prisma.BroadcastSelect;

export type AdminBroadcastSource = Prisma.BroadcastGetPayload<{
  select: typeof ADMIN_BROADCAST_SELECT;
}>;

/** The draft columns a create or an edit writes. */
export interface BroadcastDraftData {
  readonly textUz: string;
  readonly textRu: string;
  readonly buttonTextUz: string | null;
  readonly buttonTextRu: string | null;
  readonly buttonUrl: string | null;
  readonly audience: Prisma.InputJsonObject;
  readonly imageSha256: string | null;
}

export interface BroadcastAudit {
  readonly id: string;
  readonly actorId: string;
  readonly ip: string | null;
  readonly action: string;
  readonly targetId: string;
  readonly before: Prisma.InputJsonObject;
  readonly after: Prisma.InputJsonObject;
}

// One lock for every broadcast start (the daily cap and "one SENDING" are counted under it).
const SEND_LOCK_KEY = 'ggpin:broadcast-send';

/**
 * The admin side of the broadcasts (docs/04 «Rassilka»). Every write locks the row first
 * (`FOR NO KEY UPDATE`: no write changes a key, and an FK insert elsewhere is not held up).
 */
@Injectable()
export class AdminBroadcastRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.prisma.client.$transaction(fn);
  }

  client(): Db {
    return this.prisma.client;
  }

  async lock(tx: Db, id: string): Promise<BroadcastStatus | null> {
    const rows = await tx.$queryRaw<{ status: BroadcastStatus }[]>`
      SELECT "status" FROM "Broadcast" WHERE "id" = ${id} FOR NO KEY UPDATE`;
    return rows[0]?.status ?? null;
  }

  /** Serialises every start: the daily count and the one-SENDING rule read under it. */
  async lockSends(tx: Db): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${SEND_LOCK_KEY}))`;
  }

  find(db: Db, id: string): Promise<AdminBroadcastSource | null> {
    return db.broadcast.findUnique({ where: { id }, select: ADMIN_BROADCAST_SELECT });
  }

  async list(
    db: Db,
    query: AdminBroadcastListQuery,
  ): Promise<{ rows: AdminBroadcastSource[]; total: number }> {
    const where = query.status === undefined ? {} : { status: query.status };
    const [rows, total] = await Promise.all([
      db.broadcast.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.limit,
        take: query.limit,
        select: ADMIN_BROADCAST_SELECT,
      }),
      db.broadcast.count({ where }),
    ]);
    return { rows, total };
  }

  async mediaExists(db: Db, sha256: string): Promise<boolean> {
    const row = await db.mediaAsset.findUnique({ where: { sha256 }, select: { id: true } });
    return row !== null;
  }

  async create(tx: Db, data: BroadcastDraftData, createdById: string): Promise<string> {
    const row = await tx.broadcast.create({
      data: { ...data, status: 'DRAFT', createdById },
      select: { id: true },
    });
    return row.id;
  }

  /** An edit: new draft fields, the test cleared, the picture's file_id cleared with it. */
  async updateDraft(tx: Db, id: string, data: BroadcastDraftData): Promise<void> {
    await tx.broadcast.update({
      where: { id },
      data: { ...data, testSentAt: null, photoFileId: null },
      select: { id: true },
    });
  }

  async markTested(tx: Db, id: string, at: Date): Promise<void> {
    await tx.broadcast.update({ where: { id }, data: { testSentAt: at }, select: { id: true } });
  }

  async start(tx: Db, id: string, at: Date): Promise<void> {
    await tx.broadcast.update({
      where: { id },
      data: { status: 'SENDING', startedAt: at, cursorUserId: null },
      select: { id: true },
    });
  }

  async cancel(tx: Db, id: string, at: Date): Promise<void> {
    await tx.broadcast.update({
      where: { id },
      data: { status: 'CANCELLED', finishedAt: at },
      select: { id: true },
    });
  }

  /** Broadcasts started at or after `since` (any status: a cancelled start still counts). */
  startedSince(tx: Db, since: Date): Promise<number> {
    return tx.broadcast.count({ where: { startedAt: { gte: since } } });
  }

  sendingCount(tx: Db): Promise<number> {
    return tx.broadcast.count({ where: { status: 'SENDING' } });
  }

  async adminTelegramId(tx: Db, adminId: string): Promise<bigint | null> {
    const row = await tx.adminUser.findUnique({
      where: { id: adminId },
      select: { telegramId: true },
    });
    return row?.telegramId ?? null;
  }

  async createAudit(tx: Db, data: BroadcastAudit): Promise<void> {
    await tx.auditLog.create({
      data: { ...data, actorType: 'ADMIN', targetType: 'Broadcast' },
      select: { id: true },
    });
  }
}
