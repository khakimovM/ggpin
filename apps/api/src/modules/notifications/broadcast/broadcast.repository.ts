import { Injectable } from '@nestjs/common';
import type { BroadcastAudience, BroadcastStatus, Locale } from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import { PrismaService } from '../../../infra/prisma/prisma.service';
import { audienceWhere } from './broadcast-audience';

/** What one send reads of its broadcast (never the picture bytes: `photoBytes` does that). */
export interface DeliveryRow {
  readonly status: BroadcastStatus;
  readonly textUz: string;
  readonly textRu: string;
  readonly buttonTextUz: string | null;
  readonly buttonTextRu: string | null;
  readonly buttonUrl: string | null;
  readonly imageSha256: string | null;
  readonly photoFileId: string | null;
}

export interface PagerRow {
  readonly status: BroadcastStatus;
  readonly audience: unknown;
  readonly cursorUserId: string | null;
}

export interface Recipient {
  readonly id: string;
  readonly telegramId: bigint;
  readonly locale: Locale;
}

/** Whether a user may still get marketing now (a send re-checks what the page saw). */
export interface RecipientState {
  readonly marketingOptOut: boolean;
  readonly isBlocked: boolean;
  readonly botBlockedAt: Date | null;
}

export type BroadcastCounter = 'sentCount' | 'failCount' | 'blockedCount';

/**
 * The send side of the broadcasts (docs/07 «Rassilka»): the outbox consumer and the page job.
 * Every state write names the status it expects, so a cancel (or a DONE) that committed first
 * always wins and a late page or send changes nothing.
 */
@Injectable()
export class BroadcastRepository {
  constructor(private readonly prisma: PrismaService) {}

  async deliveryRow(id: string): Promise<DeliveryRow | null> {
    const row = await this.prisma.client.broadcast.findUnique({
      where: { id },
      select: {
        status: true,
        textUz: true,
        textRu: true,
        buttonTextUz: true,
        buttonTextRu: true,
        buttonUrl: true,
        imageSha256: true,
        photoFileId: true,
      },
    });
    return row === null ? null : { ...row, status: row.status as BroadcastStatus };
  }

  async photoBytes(sha256: string): Promise<{ bytes: Uint8Array; mime: string } | null> {
    return this.prisma.client.mediaAsset.findUnique({
      where: { sha256 },
      select: { bytes: true, mime: true },
    });
  }

  /** Keeps the first file_id Telegram gave for this picture (a later edit of it cleared it). */
  async savePhotoFileId(id: string, sha256: string, fileId: string): Promise<void> {
    await this.prisma.client.broadcast.updateMany({
      where: { id, imageSha256: sha256, photoFileId: null },
      data: { photoFileId: fileId },
    });
  }

  /** Telegram refused this file_id: the next send uploads the bytes again. */
  async dropPhotoFileId(id: string, fileId: string): Promise<void> {
    await this.prisma.client.broadcast.updateMany({
      where: { id, photoFileId: fileId },
      data: { photoFileId: null },
    });
  }

  recipientState(userId: string): Promise<RecipientState | null> {
    return this.prisma.client.user.findUnique({
      where: { id: userId },
      select: { marketingOptOut: true, isBlocked: true, botBlockedAt: true },
    });
  }

  async count(id: string, counter: BroadcastCounter): Promise<void> {
    await this.prisma.client.broadcast.update({
      where: { id },
      data: { [counter]: { increment: 1 } },
      select: { id: true },
    });
  }

  async pagerRow(id: string): Promise<PagerRow | null> {
    const row = await this.prisma.client.broadcast.findUnique({
      where: { id },
      select: { status: true, audience: true, cursorUserId: true },
    });
    return row === null ? null : { ...row, status: row.status as BroadcastStatus };
  }

  /** The next users of the audience after `cursor`, in id order. */
  page(
    audience: BroadcastAudience,
    cursor: string | null,
    take: number,
    now: Date,
  ): Promise<Recipient[]> {
    const where = audienceWhere(audience, now);
    return this.prisma.client.user.findMany({
      where: cursor === null ? where : { AND: [where, { id: { gt: cursor } }] },
      orderBy: { id: 'asc' },
      take,
      select: { id: true, telegramId: true, locale: true },
    });
  }

  countAudience(db: Db, audience: BroadcastAudience, now: Date): Promise<number> {
    return db.user.count({ where: audienceWhere(audience, now) });
  }

  /**
   * Moves the cursor of a SENDING broadcast from `from` to `to` (compare and set); false when it
   * is no longer SENDING or another run moved the cursor first.
   */
  async advance(id: string, from: string | null, to: string): Promise<boolean> {
    const done = await this.prisma.client.broadcast.updateMany({
      where: { id, status: 'SENDING', cursorUserId: from },
      data: { cursorUserId: to },
    });
    return done.count === 1;
  }

  /** SENDING -> DONE once every page is queued; false when it was cancelled first. */
  async finish(id: string, now: Date): Promise<boolean> {
    const done = await this.prisma.client.broadcast.updateMany({
      where: { id, status: 'SENDING' },
      data: { status: 'DONE', finishedAt: now },
    });
    return done.count === 1;
  }

  /** The SENDING broadcasts (at most one, Broadcast_one_sending) and their cursors. */
  sending(): Promise<{ id: string; cursorUserId: string | null }[]> {
    return this.prisma.client.broadcast.findMany({
      where: { status: 'SENDING' },
      select: { id: true, cursorUserId: true },
    });
  }
}
