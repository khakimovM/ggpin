import type { AdminBroadcastFieldErrorCode, BroadcastStatus } from '@repo/shared';
import { validationError } from '../../../common/admin/admin-input';

/** What the send decides on, all read under the row lock and the send lock. */
export interface SendFacts {
  readonly status: BroadcastStatus;
  readonly testSentAt: Date | null;
  /** The end of the quiet hours when `now` is inside them, else null (broadcast-schedule.ts). */
  readonly quietUntil: Date | null;
  readonly startedToday: number;
  readonly dailyMax: number;
  readonly sendingNow: number;
  readonly recipients: number;
}

/**
 * Why a send is refused, in this order (docs/04 «Rassilka»): not a draft; no test after the last
 * edit (D-72 (11)); quiet hours; another broadcast sending; the Tashkent day's cap; nobody to
 * send to. Null: it may start.
 */
export function sendRefusal(facts: SendFacts): AdminBroadcastFieldErrorCode | null {
  if (facts.status !== 'DRAFT') return 'BROADCAST_NOT_DRAFT';
  if (facts.testSentAt === null) return 'BROADCAST_TEST_REQUIRED';
  if (facts.quietUntil !== null) return 'BROADCAST_QUIET_HOURS';
  if (facts.sendingNow > 0) return 'BROADCAST_ALREADY_SENDING';
  if (facts.startedToday >= facts.dailyMax) return 'BROADCAST_DAILY_LIMIT';
  if (facts.recipients === 0) return 'BROADCAST_EMPTY_AUDIENCE';
  return null;
}

/** `400 VALIDATION_ERROR` + `fields[{ path, code }]` (the admin write runner maps it). */
export function broadcastError(path: string, code: AdminBroadcastFieldErrorCode) {
  return validationError(path, code);
}
