import type { Job } from 'bullmq';
import { GrammyError } from 'grammy';
import type { AppConfig } from '../../../../config/config.module';
import type { BroadcastCounter, DeliveryRow, RecipientState } from '../broadcast.repository';
import type { OutboxJobControl } from '../outbox-job-control';

export const CONFIG = {
  BROADCAST_RATE_PER_SEC: 25,
  BROADCAST_DAILY_MAX: 2,
} as unknown as AppConfig;

/** Noon in Tashkent. */
export const NOON = new Date('2026-12-13T07:00:00Z');
/** 23:00 in Tashkent: broadcasts send at night too (no quiet hours, D-106). */
export const NIGHT = new Date('2026-12-12T18:00:00Z');

export function control(lastAttempt = false) {
  const outcomes: string[] = [];
  const ctl: OutboxJobControl = {
    takeGate: () => Promise.resolve(),
    fail: (error) => Promise.reject(error instanceof Error ? error : new Error('fail')),
    log: (outcome) => {
      outcomes.push(outcome);
    },
    lastAttempt: () => lastAttempt,
  };
  return { ctl, outcomes };
}

export const jobOf = (data: unknown): Job => ({ id: 'bc-b1-u1', data }) as unknown as Job;

export function telegramError(code: number, description: string): GrammyError {
  return new GrammyError(
    `Call to 'sendPhoto' failed! (${code}: ${description})`,
    { ok: false, error_code: code, description },
    'sendPhoto',
    {},
  );
}

export const ROW: DeliveryRow = {
  status: 'SENDING',
  textUz: 'Salom',
  textRu: 'Привет',
  buttonTextUz: null,
  buttonTextRu: null,
  buttonUrl: null,
  imageSha256: null,
  photoFileId: null,
};

/** The send-side repository in memory. */
export class FakeBroadcastRepo {
  row: DeliveryRow | null = { ...ROW };
  user: RecipientState | null = { marketingOptOut: false, isBlocked: false, botBlockedAt: null };
  readonly counts: Record<BroadcastCounter, number> = {
    sentCount: 0,
    failCount: 0,
    blockedCount: 0,
  };
  readonly saved: string[] = [];
  readonly dropped: string[] = [];

  deliveryRow = () => Promise.resolve(this.row === null ? null : { ...this.row });
  recipientState = () => Promise.resolve(this.user);
  photoBytes = () => Promise.resolve({ bytes: new Uint8Array([1, 2, 3]), mime: 'image/png' });
  savePhotoFileId = (_id: string, _sha: string, fileId: string) => {
    this.saved.push(fileId);
    if (this.row !== null) this.row = { ...this.row, photoFileId: fileId };
    return Promise.resolve();
  };
  dropPhotoFileId = (_id: string, fileId: string) => {
    this.dropped.push(fileId);
    if (this.row !== null) this.row = { ...this.row, photoFileId: null };
    return Promise.resolve();
  };
  count = (_id: string, counter: BroadcastCounter) => {
    this.counts[counter] += 1;
    return Promise.resolve();
  };
}
