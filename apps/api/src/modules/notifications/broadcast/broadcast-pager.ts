import { Inject, Injectable } from '@nestjs/common';
import { tgBroadcastPageJobSchema, tgOutboxJobId } from '@repo/shared';
import { UnrecoverableError, type Job } from 'bullmq';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import { parseStoredAudience } from './broadcast-audience';
import { parseQuietHours, quietUntil, type QuietWindow } from './broadcast-schedule';
import { BroadcastRepository } from './broadcast.repository';
import type { OutboxJobControl } from './outbox-job-control';

/** Seconds of sending one page holds at the configured rate (25/s -> 100 users a page). */
const PAGE_SECONDS = 4;
const QUIET_WAKE_SLACK_MS = 1_000;

/** The outbox job id of one user's message: a page queued twice adds it once. */
export const broadcastMessageId = (broadcastId: string, userId: string): string =>
  tgOutboxJobId('bc', broadcastId, userId);

/** The page job that starts at `cursor` (null: the first page). */
export const broadcastPageJobId = (broadcastId: string, cursor: string | null): string =>
  tgOutboxJobId('bcp', broadcastId, cursor ?? 'start');

/**
 * The `broadcast-send` work of docs/07 «Rassilka», as the outbox's `broadcast-page` job: one run
 * queues the next page of the audience (users by id after `Broadcast.cursorUserId`), moves the
 * cursor, and adds the next page job `PAGE_SECONDS` later, so the messages go at
 * BROADCAST_RATE_PER_SEC and the outbox never holds more than a page or two of them.
 *
 * - A restart or a retry re-reads the cursor from the database. A page queued but not yet
 *   recorded is queued again with the same job ids (`bc-<broadcastId>-<userId>`): nobody gets it
 *   twice. The cursor moves only from the value this run read (compare and set), so two runs of
 *   one broadcast can never move it backwards; the slower one stops.
 * - Quiet hours: the job waits (delayed, no attempt spent) until they end; status stays SENDING.
 * - CANCELLED (or anything but SENDING): the run ends and adds no next page.
 * - The audience is evaluated per page: a user who opted out meanwhile is not queued.
 * - No page left: SENDING -> DONE. Messages already queued still go (DONE is not CANCELLED).
 */
@Injectable()
export class BroadcastPager {
  private readonly quiet: QuietWindow | null;
  private readonly pageSize: number;
  private readonly pageDelayMs: number;

  constructor(
    private readonly repo: BroadcastRepository,
    private readonly outbox: TgOutboxEnqueuer,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) config: AppConfig,
  ) {
    this.quiet = parseQuietHours(config.BROADCAST_QUIET_HOURS);
    this.pageSize = config.BROADCAST_RATE_PER_SEC * PAGE_SECONDS;
    this.pageDelayMs = PAGE_SECONDS * 1_000;
  }

  async run(job: Job, ctl: OutboxJobControl): Promise<void> {
    const parsed = tgBroadcastPageJobSchema.safeParse(job.data);
    if (!parsed.success) {
      ctl.log('invalid-payload');
      throw new UnrecoverableError('invalid broadcast page payload');
    }
    const { broadcastId } = parsed.data;
    const row = await this.repo.pagerRow(broadcastId);
    if (row === null || row.status !== 'SENDING') {
      ctl.log('broadcast-page-stopped');
      return;
    }
    const now = this.clock.now();
    const until = quietUntil(now, this.quiet);
    if (until !== null) {
      ctl.log('broadcast-page-quiet-hours');
      await ctl.delay(until.getTime() - now.getTime() + QUIET_WAKE_SLACK_MS);
    }
    const audience = parseStoredAudience(row.audience);
    if (audience === null) {
      ctl.log('broadcast-page-bad-audience');
      throw new UnrecoverableError('broadcast audience does not parse');
    }
    const users = await this.repo.page(audience, row.cursorUserId, this.pageSize, now);
    const last = users.at(-1);
    if (last === undefined) {
      ctl.log(
        (await this.repo.finish(broadcastId, now)) ? 'broadcast-done' : 'broadcast-page-stopped',
      );
      return;
    }
    for (const user of users) {
      await this.outbox.enqueueBroadcast(broadcastMessageId(broadcastId, user.id), {
        broadcastId,
        chatId: user.telegramId.toString(),
        userId: user.id,
        locale: user.locale,
      });
    }
    if (!(await this.repo.advance(broadcastId, row.cursorUserId, last.id))) {
      ctl.log('broadcast-page-stopped');
      return;
    }
    await this.outbox.addBroadcastPage(
      broadcastPageJobId(broadcastId, last.id),
      broadcastId,
      this.pageDelayMs,
    );
    ctl.log('broadcast-page-queued');
  }
}
