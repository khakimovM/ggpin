import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { scrubSecretsInText } from '@repo/shared';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import { TgOutboxEnqueuer } from '../tg-outbox.enqueuer';
import { broadcastPageJobId } from './broadcast-pager';
import { BroadcastRepository } from './broadcast.repository';

/** How often the api looks for a SENDING broadcast whose page job is gone. */
export const BROADCAST_RESUME_INTERVAL_MS = 60_000;

/**
 * Keeps a SENDING broadcast moving (docs/07 «Rassilka»).
 * - `start`: after the send's commit, the first page job (`bcp-<id>-start`). Best effort: if Redis
 *   is down at that moment, the resumer adds it a minute later.
 * - Resumer (every minute, only where the outbox worker runs): for each SENDING broadcast, the page
 *   job of its current cursor. Missing on two looks in a row (a run is between moving the cursor
 *   and adding the next job for a few ms, never a minute) -> added; failed (attempts used up) ->
 *   retried. A page job that already ran moved the cursor, so its id is never looked for again;
 *   a twin run is harmless (same message ids, compare-and-set cursor).
 */
@Injectable()
export class BroadcastScheduler implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Broadcast');
  private timer: NodeJS.Timeout | undefined;
  private missingOnce = new Set<string>();

  constructor(
    private readonly repo: BroadcastRepository,
    private readonly outbox: TgOutboxEnqueuer,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** The first page of a broadcast that just became SENDING. Never throws. */
  async start(broadcastId: string): Promise<boolean> {
    try {
      await this.outbox.addBroadcastPage(broadcastPageJobId(broadcastId, null), broadcastId, 0);
      return true;
    } catch (error) {
      this.warn(`broadcast=${broadcastId} first page not queued`, error);
      return false;
    }
  }

  onApplicationBootstrap(): void {
    // Same switch as the outbox worker: an app that does not send must not schedule sends.
    if (this.config.TELEGRAM_BOT_MODE === 'off') return;
    this.timer = setInterval(() => {
      void this.resume();
    }, BROADCAST_RESUME_INTERVAL_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== undefined) clearInterval(this.timer);
  }

  /** One look at every SENDING broadcast (public for tests). Never throws. */
  async resume(): Promise<void> {
    try {
      const seenMissing = new Set<string>();
      for (const row of await this.repo.sending()) {
        const jobId = broadcastPageJobId(row.id, row.cursorUserId);
        const job = await this.outbox.job(jobId);
        if (job === null) {
          if (this.missingOnce.has(jobId)) {
            await this.outbox.addBroadcastPage(jobId, row.id, 0);
            this.logger.warn(`broadcast=${row.id} page job re-added`);
          } else {
            seenMissing.add(jobId);
          }
        } else if (await job.isFailed()) {
          await job.retry('failed');
          this.logger.warn(`broadcast=${row.id} failed page job retried`);
        }
      }
      this.missingOnce = seenMissing;
    } catch (error) {
      this.warn('broadcast resume failed', error);
    }
  }

  private warn(message: string, error: unknown): void {
    // ioredis messages can quote the connection URL (password).
    const reason = error instanceof Error ? scrubSecretsInText(error.message) : 'unknown error';
    this.logger.warn(`${message}: ${reason.slice(0, 200)}`);
  }
}
