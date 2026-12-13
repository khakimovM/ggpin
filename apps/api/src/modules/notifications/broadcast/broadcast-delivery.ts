import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  MEDIA_EXTENSIONS,
  MediaMimeSchema,
  tgBroadcastJobSchema,
  type TgBroadcastJob,
} from '@repo/shared';
import { UnrecoverableError, type Job } from 'bullmq';
import { GrammyError } from 'grammy';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import { TG_OUTBOX_SENDER, type BroadcastPhoto, type TgOutboxSender } from '../tg-outbox.sender';
import { renderBroadcast } from './broadcast-render';
import { parseQuietHours, quietUntil, type QuietWindow } from './broadcast-schedule';
import {
  BroadcastRepository,
  type BroadcastCounter,
  type DeliveryRow,
} from './broadcast.repository';
import type { OutboxJobControl } from './outbox-job-control';

const BLOCKED_BY_USER = /bot was blocked by the user|user is deactivated/i;
// A file_id Telegram no longer accepts (another bot token, an expired file): upload the bytes.
const BAD_FILE_ID = /file|identifier|photo/i;
// A paused message wakes a little after the quiet hours end, never exactly on the boundary.
const QUIET_WAKE_SLACK_MS = 1_000;

/**
 * Sends one broadcast message (`broadcast` job of the outbox, docs/07 «Rassilka», D-106). It
 * reads the broadcast when it sends: a CANCELLED one sends nothing, a user who opted out, was
 * blocked or blocked the bot since the page was queued is skipped, inside the quiet hours the job
 * waits for their end. The owner's test (userId null) goes in any state but CANCELLED and counts
 * nowhere.
 *
 * Picture: by Telegram's file_id once one send uploaded the bytes (the owner's test usually does);
 * a 400 about that file_id drops it and sends the bytes once more in the same run.
 * Counters: sent after a send; blocked on a 403 from a user who blocked the bot; failed on any
 * other 403/400 and on the last attempt of a network error. A 429 counts nothing (it comes back).
 * Bookkeeping after a send is best effort: a failed counter never re-sends the message.
 */
@Injectable()
export class BroadcastDelivery {
  private readonly logger = new Logger('Broadcast');
  private readonly quiet: QuietWindow | null;

  constructor(
    @Inject(TG_OUTBOX_SENDER) private readonly sender: TgOutboxSender,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly repo: BroadcastRepository,
  ) {
    this.quiet = parseQuietHours(config.BROADCAST_QUIET_HOURS);
  }

  async deliver(job: Job, ctl: OutboxJobControl): Promise<void> {
    const parsed = tgBroadcastJobSchema.safeParse(job.data);
    if (!parsed.success) {
      ctl.log('invalid-payload');
      throw new UnrecoverableError('invalid broadcast payload');
    }
    const data = parsed.data;
    const row = await this.repo.deliveryRow(data.broadcastId);
    if (row === null || !(await this.shouldSend(row, data, ctl))) return;

    const message = renderBroadcast(row, data.locale);
    const photo = await this.photoOf(data.broadcastId, row);
    await ctl.takeGate(data.chatId);
    try {
      const sent = await this.sendWithFallback(data, message, photo, row, ctl);
      if (photo?.kind === 'bytes' && sent !== null && row.imageSha256 !== null) {
        await this.quietly(() =>
          this.repo.savePhotoFileId(data.broadcastId, row.imageSha256 ?? '', sent),
        );
      }
    } catch (error) {
      if (data.userId !== null) await this.countFailure(data.broadcastId, error, ctl);
      return ctl.fail(error, data.chatId);
    }
    if (data.userId !== null)
      await this.quietly(() => this.repo.count(data.broadcastId, 'sentCount'));
    ctl.log(data.userId === null ? 'broadcast-test-sent' : 'broadcast-sent', data.chatId);
  }

  private async shouldSend(row: DeliveryRow, data: TgBroadcastJob, ctl: OutboxJobControl) {
    if (row.status === 'CANCELLED' || (data.userId !== null && row.status === 'DRAFT')) {
      ctl.log('broadcast-cancelled', data.chatId);
      return false;
    }
    if (data.userId === null) return true;
    const now = this.clock.now();
    const until = quietUntil(now, this.quiet);
    if (until !== null) {
      ctl.log('broadcast-quiet-hours', data.chatId);
      await ctl.delay(until.getTime() - now.getTime() + QUIET_WAKE_SLACK_MS);
    }
    const user = await this.repo.recipientState(data.userId);
    if (user === null || user.marketingOptOut || user.isBlocked || user.botBlockedAt !== null) {
      ctl.log('broadcast-skipped', data.chatId);
      return false;
    }
    return true;
  }

  private async sendWithFallback(
    data: TgBroadcastJob,
    message: ReturnType<typeof renderBroadcast>,
    photo: BroadcastPhoto | null,
    row: DeliveryRow,
    ctl: OutboxJobControl,
  ): Promise<string | null> {
    const send = (p: BroadcastPhoto | null) =>
      this.sender.sendBroadcast({
        chatId: data.chatId,
        html: message.html,
        replyMarkup: message.replyMarkup,
        photo: p,
      });
    try {
      return (await send(photo)).photoFileId;
    } catch (error) {
      if (photo?.kind !== 'fileId' || !isBadFileId(error)) throw error;
      ctl.log('broadcast-file-id-refused', data.chatId);
      await this.quietly(() => this.repo.dropPhotoFileId(data.broadcastId, photo.fileId));
      const bytes = await this.bytesOf(row);
      const sent = await send(bytes);
      if (row.imageSha256 !== null && sent.photoFileId !== null) {
        const fileId = sent.photoFileId;
        await this.quietly(() =>
          this.repo.savePhotoFileId(data.broadcastId, row.imageSha256 ?? '', fileId),
        );
      }
      return null;
    }
  }

  private async photoOf(broadcastId: string, row: DeliveryRow): Promise<BroadcastPhoto | null> {
    if (row.imageSha256 === null) return null;
    if (row.photoFileId !== null) return { kind: 'fileId', fileId: row.photoFileId };
    const bytes = await this.bytesOf(row);
    this.logger.log(`broadcast=${broadcastId} photo=upload`);
    return bytes;
  }

  private async bytesOf(row: DeliveryRow): Promise<BroadcastPhoto> {
    const sha256 = row.imageSha256;
    const media = sha256 === null ? null : await this.repo.photoBytes(sha256);
    const mime = MediaMimeSchema.safeParse(media?.mime);
    // The FK keeps the picture; a row without it is a broken database, never a retry.
    if (sha256 === null || media === null || !mime.success) {
      throw new UnrecoverableError('broadcast picture missing');
    }
    return {
      kind: 'bytes',
      bytes: media.bytes,
      filename: `${sha256}.${MEDIA_EXTENSIONS[mime.data]}`,
    };
  }

  private async countFailure(broadcastId: string, error: unknown, ctl: OutboxJobControl) {
    let counter: BroadcastCounter | null = null;
    if (error instanceof GrammyError) {
      if (error.error_code === 403) {
        counter = BLOCKED_BY_USER.test(error.description) ? 'blockedCount' : 'failCount';
      } else if (error.error_code === 400) {
        counter = 'failCount';
      }
      // 429 comes back after retry_after: nothing to count yet.
    } else if (error instanceof UnrecoverableError || ctl.lastAttempt()) {
      counter = 'failCount';
    }
    if (counter !== null) {
      const which = counter;
      await this.quietly(() => this.repo.count(broadcastId, which));
    }
  }

  /** A bookkeeping write after the message's fate is known: logged, never thrown (no re-send). */
  private async quietly(write: () => Promise<void>): Promise<void> {
    try {
      await write();
    } catch (error) {
      // The error's name and Prisma code only: a message could quote row values.
      const name = error instanceof Error ? error.name : 'unknown';
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
      this.logger.warn(`broadcast bookkeeping failed: ${name} ${code}`.trim());
    }
  }
}

function isBadFileId(error: unknown): boolean {
  return (
    error instanceof GrammyError && error.error_code === 400 && BAD_FILE_ID.test(error.description)
  );
}
