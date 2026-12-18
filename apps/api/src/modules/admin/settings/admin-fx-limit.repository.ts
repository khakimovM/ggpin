import { Injectable } from '@nestjs/common';
import { latestFxJumpLimit, type Prisma } from '@repo/db';
import type { Db } from '../../../infra/prisma/db';
import { PrismaService } from '../../../infra/prisma/prisma.service';

export const FX_JUMP_LIMIT_ACTION = 'FX_JUMP_LIMIT';
export const FX_JUMP_LIMIT_TARGET = 'FxJumpLimit';

export interface FxJumpLimitAudit {
  readonly id: string;
  readonly actorId: string;
  readonly before: Prisma.InputJsonObject;
  readonly after: Prisma.InputJsonObject;
  readonly reason: string;
  readonly ip: string | null;
}

/** All Prisma access of the jump limit setting (append-only table FxJumpLimit). */
@Injectable()
export class AdminFxLimitRepository {
  constructor(private readonly prisma: PrismaService) {}

  get client(): Db {
    return this.prisma.client;
  }

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.prisma.client.$transaction(fn);
  }

  /** Serialises the writers: each sees the limit the one before it committed. */
  async lock(tx: Db): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('ggpin:fx:jump-limit'))::text`;
  }

  latest(db: Db): ReturnType<typeof latestFxJumpLimit> {
    return latestFxJumpLimit(db);
  }

  /** The audit row first: the setting's id is that row's (foreign key). */
  async insert(tx: Db, maxJumpBps: number, audit: FxJumpLimitAudit): Promise<void> {
    await tx.auditLog.create({
      data: {
        ...audit,
        actorType: 'ADMIN',
        action: FX_JUMP_LIMIT_ACTION,
        targetType: FX_JUMP_LIMIT_TARGET,
        targetId: audit.id,
      },
      select: { id: true },
    });
    await tx.fxJumpLimit.create({ data: { id: audit.id, maxJumpBps }, select: { id: true } });
  }
}
