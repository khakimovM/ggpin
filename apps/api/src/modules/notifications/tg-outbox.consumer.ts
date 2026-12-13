import { Inject, Injectable, Logger } from '@nestjs/common';
import { TG_OUTBOX_PRIORITY, describeErrorForLog, tgOutboxJobSchema } from '@repo/shared';
import { DelayedError, UnrecoverableError, type Job } from 'bullmq';
import { GrammyError } from 'grammy';
import { CLOCK, type Clock } from '../../common/clock/clock';
import { APP_CONFIG, type AppConfig } from '../../config/config.module';
import { RedisService } from '../../infra/redis/redis.service';
import { UsersService } from '../users/users.service';
import { BroadcastDelivery } from './broadcast/broadcast-delivery';
import { BroadcastPager } from './broadcast/broadcast-pager';
import type { OutboxJobControl } from './broadcast/outbox-job-control';
import { maskChatId, maskChatInJobId } from './chat-id-mask';
import {
  hasOnlyOwnButtonLinks,
  outboxButtonOrigins,
  type OutboxButtonOrigins,
} from './outbox-button-origins';
import { chatGateKey } from './tg-outbox.gate-key';
import { TG_BROADCAST_JOB_NAME, TG_BROADCAST_PAGE_JOB_NAME } from './tg-outbox.enqueuer';
import { TG_OUTBOX_SENDER, type TgOutboxSender } from './tg-outbox.sender';
import { SLOT_RETRY_OFFSET_MS, chatTurn, releaseChatSlot, slotScriptOn } from './tg-outbox.slots';

export { chatGateKey } from './tg-outbox.gate-key';

const CHAT_GAP_MS = 1_000;
// PTTL said the gate is already gone (-2): try again almost at once.
const GATE_GONE_RETRY_MS = 5;
const MIN_RETRY_AFTER_MS = 1_000;
const MAX_LOGGED_ERROR_CHARS = 200;
const BLOCKED_BY_USER = /bot was blocked by the user|user is deactivated/i;

/**
 * Sends one outbox message. Retry policy lives here, not in the transport:
 * - per chat at most 1 message/s (Redis `SET NX PX 1000`): a second message is delayed, not
 *   dropped. An api critical job (and the owner code) takes the gate as soon as it opens (its PTTL),
 *   so it is the next message to that chat. Every other job reserved a slot of its chat when it was
 *   added (tg-outbox.slots.ts, P11-S6 round 4) and runs only when no earlier slot of the chat is
 *   still waiting and the gate is open (`chatTurn`); otherwise it comes back when its turn is due.
 *   A chat's messages so leave in slot order, and a flood to one chat goes active about once per
 *   job, leaving the limiter to the other chats;
 * - 429: delay by `retry_after` via moveToDelayed + DelayedError, which does not consume an
 *   attempt (BullMQ calls moveToDelayed with skipAttempt: true);
 * - 403 blocked/deactivated: flag the user, never retry; any other 400: never retry (deterministic);
 * - anything else (network, 5xx) is rethrown and retried with the queue backoff.
 * A job whose button opens a foreign origin (outbox-button-origins.ts) is never sent.
 *
 * Logs carry job id, attempt, outcome and a masked chat id. Never message text, markup,
 * the token, or an unscrubbed error message (grammY HttpError text may quote the API URL).
 */
@Injectable()
export class TgOutboxConsumer {
  private readonly logger = new Logger('TgOutbox');
  private readonly origins: OutboxButtonOrigins;

  constructor(
    @Inject(TG_OUTBOX_SENDER) private readonly sender: TgOutboxSender,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly redis: RedisService,
    private readonly users: UsersService,
    @Inject(APP_CONFIG) config: AppConfig,
    private readonly broadcasts: BroadcastDelivery,
    private readonly pager: BroadcastPager,
  ) {
    this.origins = outboxButtonOrigins(config);
  }

  async handle(job: Job, token: string | undefined): Promise<void> {
    // Broadcasts (docs/07 «Rassilka»): ids-only jobs rendered from the database when they send.
    if (job.name === TG_BROADCAST_JOB_NAME || job.name === TG_BROADCAST_PAGE_JOB_NAME) {
      if (token === undefined) throw new Error('worker token missing');
      const ctl = this.control(job, token);
      return job.name === TG_BROADCAST_JOB_NAME
        ? this.broadcasts.deliver(job, ctl)
        : this.pager.run(job, ctl);
    }
    const parsed = tgOutboxJobSchema.safeParse(job.data);
    if (!parsed.success) {
      this.log(job, 'invalid-payload');
      throw new UnrecoverableError('invalid tg-outbox payload');
    }
    const data = parsed.data;
    if (!hasOnlyOwnButtonLinks(data, this.origins)) {
      this.log(job, 'foreign-button-origin');
      throw new UnrecoverableError('invalid tg-outbox payload');
    }
    if (token === undefined) throw new Error('worker token missing');

    await this.takeGate(job, token, data.chatId);
    try {
      await this.sender.send(data);
    } catch (error) {
      await this.mapError(error, job, token, data.chatId);
    }
    this.log(job, 'sent', data.chatId);
  }

  /** The gate, error mapping and delay of this consumer, lent to a broadcast handler. */
  private control(job: Job, token: string): OutboxJobControl {
    return {
      takeGate: (chatId) => this.takeGate(job, token, chatId),
      fail: async (error, chatId) => {
        await this.mapError(error, job, token, chatId);
        throw error;
      },
      delay: (ms) => this.delay(job, token, ms),
      log: (outcome, chatId) => {
        this.log(job, outcome, chatId);
      },
      lastAttempt: () => job.attemptsMade + 1 >= (job.opts.attempts ?? 1),
    };
  }

  /** Takes the chat's send gate, or delays the job (no attempt spent) and stops this run. */
  private async takeGate(job: Job, token: string, chatId: string): Promise<void> {
    const client = this.redis.client;
    // Every job but an api critical one has a slot (or reserves one now: a retry, a 429).
    const slotted = job.opts.priority === TG_OUTBOX_PRIORITY.critical ? undefined : job.id;
    if (slotted !== undefined) {
      const wait = await chatTurn(slotScriptOn(client), chatId, slotted);
      if (wait > 0) {
        this.log(job, 'chat-throttled', chatId);
        await this.delay(job, token, wait);
      }
    }
    const gate = await client.set(chatGateKey(chatId), '1', 'PX', CHAT_GAP_MS, 'NX');
    if (gate === null) {
      // An api critical job (or one in its turn that an api critical job just beat to the gate):
      // back when the gate opens; a reserved one just after, so an api critical one goes first.
      this.log(job, 'chat-throttled', chatId);
      const opensIn = gateDelayMs(await client.pttl(chatGateKey(chatId)));
      await this.delay(
        job,
        token,
        slotted === undefined ? opensIn : opensIn + SLOT_RETRY_OFFSET_MS,
      );
    }
    if (slotted !== undefined) await releaseChatSlot(client, chatId, slotted);
  }

  private async mapError(error: unknown, job: Job, token: string, chatId: string): Promise<void> {
    if (error instanceof GrammyError) {
      if (error.error_code === 429) {
        this.log(job, 'rate-limited', chatId);
        const retryAfter = error.parameters.retry_after ?? 1;
        await this.delay(job, token, Math.max(retryAfter * 1_000, MIN_RETRY_AFTER_MS));
      }
      if (error.error_code === 403) {
        if (BLOCKED_BY_USER.test(error.description)) {
          await this.users.markBotBlocked(BigInt(chatId), this.clock.now());
          this.log(job, 'blocked-by-user', chatId);
        } else {
          this.log(job, 'forbidden', chatId);
        }
        throw new UnrecoverableError('telegram 403');
      }
      if (error.error_code === 400) {
        // Deterministic (chat not found, can't parse entities, message too long): a retry
        // cannot succeed. The description is Telegram's text and never quotes the message.
        this.log(job, 'bad-request', chatId, error);
        throw new UnrecoverableError('telegram 400');
      }
    }
    this.log(job, 'retry', chatId, error);
    throw error;
  }

  /** Reschedules the job without consuming an attempt and stops this run. */
  private async delay(job: Job, token: string, ms: number): Promise<never> {
    await job.moveToDelayed(Date.now() + ms, token);
    throw new DelayedError();
  }

  private log(job: Job, outcome: string, chatId?: string, error?: unknown): void {
    const parts = [
      // The id of an owner-alert job ends with the chat id: masked like the `chat=` part (D-53).
      `job=${job.id === undefined ? '?' : maskChatInJobId(job.id, chatId)}`,
      `attempt=${job.attemptsMade + 1}`,
      `outcome=${outcome}`,
      ...(chatId === undefined ? [] : [`chat=${maskChatId(chatId)}`]),
      ...(error === undefined ? [] : [`error=${describeError(error)}`]),
    ];
    this.logger.log(parts.join(' '));
  }
}

/**
 * How long a job that found the gate closed waits: until the gate opens, from its PTTL.
 * -2 (the gate just expired): retry at once; -1 (no expiry, never written that way): a full gap.
 */
export function gateDelayMs(gateTtl: number): number {
  const opensIn = gateTtl === -2 ? GATE_GONE_RETRY_MS : gateTtl < 0 ? CHAT_GAP_MS : gateTtl;
  return Math.max(opensIn, 1);
}

// A database error (a user lookup that failed) is described from names only (review M1).
function describeError(error: unknown): string {
  return describeErrorForLog(error, MAX_LOGGED_ERROR_CHARS);
}
