import { randomUUID } from 'node:crypto';
import type { TgOutboxJob } from '@repo/shared';
import { Queue } from 'bullmq';
import { GrammyError } from 'grammy';
import type { NotifyQueueNames } from '../notify.worker';
import type { BroadcastMessage, BroadcastSent, TgOutboxSender } from '../tg-outbox.sender';

export type Script = (job: TgOutboxJob, call: number) => Promise<void>;

export const wait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `condition` until true; the deadline is monotonic (performance.now: no wall-clock steps). */
export async function waitFor(condition: () => boolean | Promise<boolean>, timeoutMs = 10_000) {
  const deadline = performance.now() + timeoutMs;
  while (!(await condition())) {
    if (performance.now() > deadline) throw new Error('waitFor timed out');
    await wait(25);
  }
}

export function telegramError(code: number, description: string, retryAfter?: number): GrammyError {
  return new GrammyError(
    `Call to 'sendMessage' failed! (${code}: ${description})`,
    {
      ok: false,
      error_code: code,
      description,
      parameters: retryAfter === undefined ? {} : { retry_after: retryAfter },
    },
    'sendMessage',
    {},
  );
}

export interface Sent {
  readonly job: TgOutboxJob;
  readonly at: number;
  /** performance.now() at the send: gaps that survive a step of the wall clock (WSL). */
  readonly mono: number;
}

export class FakeSender implements TgOutboxSender {
  readonly sent: Sent[] = [];
  readonly calls = new Map<string, number>();
  script: Script = () => Promise.resolve();

  async send(job: TgOutboxJob): Promise<void> {
    const call = (this.calls.get(job.chatId) ?? 0) + 1;
    this.calls.set(job.chatId, call);
    await this.script(job, call);
    this.sent.push({ job, at: Date.now(), mono: performance.now() });
  }

  /** Broadcast sends (D-106), in order; `broadcastScript` may throw a Telegram error first. */
  readonly broadcasts: BroadcastMessage[] = [];
  broadcastScript: (message: BroadcastMessage) => Promise<BroadcastSent> = (message) =>
    Promise.resolve({ photoFileId: message.photo === null ? null : 'AgACfake_file_id' });

  async sendBroadcast(message: BroadcastMessage): Promise<BroadcastSent> {
    const sent = await this.broadcastScript(message);
    this.broadcasts.push(message);
    return sent;
  }

  deliveriesTo(chatId: string): Sent[] {
    return this.sent.filter((s) => s.job.chatId === chatId);
  }
}

/** Private names for the three notify queues NotifyWorker starts (never the shared ones). */
export function privateNotifyQueueNames(tag: string): NotifyQueueNames {
  const run = randomUUID();
  return {
    api: `notify-${tag}-${run}`,
    fulfillment: `notify-fulfillment-${tag}-${run}`,
    bankfeed: `notify-bankfeed-${tag}-${run}`,
  };
}

/** Removes the private notify queues of a suite from Redis. */
export async function obliterateNotifyQueues(
  names: NotifyQueueNames,
  redisUrl: string,
): Promise<void> {
  for (const name of [names.api, names.fulfillment, names.bankfeed]) {
    const queue = new Queue(name, { connection: { url: redisUrl } });
    await queue.obliterate({ force: true });
    await queue.close();
  }
}
