import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import {
  QUEUES,
  TG_OUTBOX_PRIORITY,
  tgBroadcastJobSchema,
  tgBroadcastPageJobSchema,
  tgOutboxJobSchema,
  type NotifySource,
  type TgBroadcastJob,
  type TgOutboxJob,
  type TgOutboxPriority,
} from '@repo/shared';
import type { Job, JobsOptions, Queue } from 'bullmq';
import { laneOf, reserveChatSlot, slotScriptOnQueueClient } from './tg-outbox.slots';

export const TG_OUTBOX_JOB_NAME = 'send';
/** One broadcast message to one chat (docs/07 «Rassilka», `tgBroadcastJobSchema`). */
export const TG_BROADCAST_JOB_NAME = 'broadcast';
/** How long a broadcast message job id stays in Redis after it ran (3 days). */
const BROADCAST_JOB_RETENTION_SEC = 3 * 24 * 60 * 60;
/** The page job of a broadcast (`tgBroadcastPageJobSchema`). */
export const TG_BROADCAST_PAGE_JOB_NAME = 'broadcast-page';

/**
 * The one way to put a Telegram message on the outbox.
 *
 * SECURITY: never put an OTP / login code in an `enqueue` job. Those jobs stay in Redis for days
 * (QUEUE_JOB_DEFAULTS retention) and are readable by anyone with Redis access; the bot replies
 * with login codes directly inside the update handler instead. The one exception is the owner's
 * confirmation code of the owner CLI (D-46): it goes through `enqueueEphemeral`, whose job is
 * deleted as soon as it is sent or finally fails, and the CLI `discard`s it when it is done.
 *
 * Idempotency: `messageId` becomes the BullMQ jobId, and adding an existing jobId is a no-op,
 * so a retried producer (e.g. "order delivered" re-emitted) sends one message. Build it with
 * `tgOutboxJobId('order', orderId, 'delivered')`: it must be stable per logical message and
 * contain no ':' (BullMQ rejects it).
 *
 * Priority (S6 audit M-1 (b)): every job is added with a BullMQ priority, `normal` unless the
 * caller says `critical` (the owner alerts in CRITICAL_OWNER_ALERTS). BullMQ runs unprioritized
 * jobs before all prioritized ones, so no job may be added without one. A delayed job (per-chat
 * gate, 429) keeps its priority when it comes back, so the gate is unchanged.
 *
 * Slots (P11-S6 round 4, tg-outbox.slots.ts): every job but a `critical` one reserves its chat's
 * next slot on its lane (by tier and by `source`, the notify queue it came from) and is added
 * delayed to that slot, so it never goes active before its turn. A critical job reserves nothing.
 */
@Injectable()
export class TgOutboxEnqueuer {
  constructor(@InjectQueue(QUEUES.TG_OUTBOX) private readonly queue: Queue) {}

  async enqueue(
    messageId: string,
    job: TgOutboxJob,
    priority: TgOutboxPriority = 'normal',
    source: NotifySource = 'api',
  ): Promise<void> {
    const data = tgOutboxJobSchema.parse(job);
    await this.addSlotted(TG_OUTBOX_JOB_NAME, messageId, data, data.chatId, priority, source);
  }

  /**
   * One broadcast message (ids only, docs/07 «Rassilka»), `bulk` priority: every order, payment
   * and alert message of the same moment goes first. `messageId` is `bc-<broadcastId>-<userId>`,
   * so a page queued twice (a restart) adds nothing the second time.
   */
  async enqueueBroadcast(messageId: string, job: TgBroadcastJob): Promise<void> {
    const data = tgBroadcastJobSchema.parse(job);
    await this.addSlotted(TG_BROADCAST_JOB_NAME, messageId, data, data.chatId, 'bulk', 'api', {
      // The id is the "already queued" proof of a page re-run: keep it for days, not only the
      // queue's last 1000 completions (a busy broadcast would evict them in under a minute).
      // The job holds ids only (no text), so the longer retention keeps no message content.
      removeOnComplete: { age: BROADCAST_JOB_RETENTION_SEC },
      removeOnFail: { age: BROADCAST_JOB_RETENTION_SEC },
    });
  }

  /** The page job of a broadcast, `delayMs` from now (its id names the cursor it starts at). */
  async addBroadcastPage(jobId: string, broadcastId: string, delayMs: number): Promise<void> {
    const data = tgBroadcastPageJobSchema.parse({ broadcastId });
    const opts = { jobId, priority: TG_OUTBOX_PRIORITY.bulk };
    await this.queue.add(
      TG_BROADCAST_PAGE_JOB_NAME,
      data,
      delayMs > 0 ? { ...opts, delay: delayMs } : opts,
    );
  }

  /** A job by id (the broadcast scheduler looks at its page job), or null. */
  async job(jobId: string): Promise<Job | null> {
    return (await this.queue.getJob(jobId)) ?? null;
  }

  private async addSlotted(
    name: string,
    messageId: string,
    data: object,
    chatId: string,
    priority: TgOutboxPriority,
    source: NotifySource,
    retention: JobsOptions = {},
  ): Promise<void> {
    const opts = { ...retention, jobId: messageId, priority: TG_OUTBOX_PRIORITY[priority] };
    const lane = laneOf(priority, source);
    const delay =
      lane === null
        ? 0
        : await reserveChatSlot(
            slotScriptOnQueueClient(await this.queue.client),
            chatId,
            messageId,
            this.queue.toKey(messageId),
            lane,
          );
    await this.queue.add(name, data, delay > 0 ? { ...opts, delay } : opts);
  }

  /**
   * A message that must not outlive its sending (an owner code): no retention at all. Critical
   * priority: the code unlocks a money-moving CLI action and expires (OTP_CODE_TTL_SEC), so a flood
   * of ordinary alerts to the same chat must never hold it back.
   */
  async enqueueEphemeral(messageId: string, job: TgOutboxJob): Promise<void> {
    const data = tgOutboxJobSchema.parse(job);
    await this.queue.add(TG_OUTBOX_JOB_NAME, data, {
      jobId: messageId,
      priority: TG_OUTBOX_PRIORITY.critical,
      removeOnComplete: true,
      removeOnFail: true,
    });
  }

  /** Removes a job that is still waiting or delayed (a job being sent right now stays). */
  async discard(messageId: string): Promise<void> {
    await this.queue.remove(messageId);
  }
}
