/**
 * What the outbox consumer lends a broadcast handler for one job run (tg-outbox.consumer.ts): the
 * same per-chat gate, error mapping and delay as every other outbox message, so a broadcast keeps
 * the 1 msg/s per chat rule, `retry_after` on 429, `botBlockedAt` on 403 and no retry on 400.
 */
export interface OutboxJobControl {
  /** Takes the chat's send gate, or delays the job (no attempt spent) and stops this run. */
  takeGate(chatId: string): Promise<void>;
  /** Maps a Telegram/transport error to the queue's decision; always throws. */
  fail(error: unknown, chatId: string): Promise<never>;
  /** Moves the job to `delayMs` from now (no attempt spent) and stops this run. */
  delay(delayMs: number): Promise<never>;
  /** One log line: job id, attempt, outcome, masked chat. Never text. */
  log(outcome: string, chatId?: string): void;
  /** True when a thrown error now would be this job's last attempt. */
  lastAttempt(): boolean;
}
