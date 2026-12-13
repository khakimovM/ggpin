import { TASHKENT_UTC_OFFSET_MINUTES } from '@repo/shared';

// When a broadcast may send (docs/07 «Rassilka», D-72 (11)): never inside the quiet hours of the
// Tashkent day (BROADCAST_QUIET_HOURS, default 22:00-09:00, may cross midnight). Pure functions:
// the admin send check and the send job read the same window.

const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
const OFFSET_MS = TASHKENT_UTC_OFFSET_MINUTES * MINUTE_MS;

/** A quiet window in minutes of the Tashkent day: [start, end), crossing midnight when end < start. */
export interface QuietWindow {
  readonly startMinute: number;
  readonly endMinute: number;
}

/** `HH:MM-HH:MM` (already shape-checked by the env schema); equal ends = no quiet hours (null). */
export function parseQuietHours(value: string): QuietWindow | null {
  const match = /^(\d{2}):(\d{2})-(\d{2}):(\d{2})$/.exec(value);
  if (match === null) throw new Error('BROADCAST_QUIET_HOURS must be HH:MM-HH:MM');
  const [, h1, m1, h2, m2] = match.map(Number);
  const startMinute = (h1 ?? 0) * 60 + (m1 ?? 0);
  const endMinute = (h2 ?? 0) * 60 + (m2 ?? 0);
  return startMinute === endMinute ? null : { startMinute, endMinute };
}

/** Minutes since Tashkent midnight (whole minutes; seconds count towards the next check). */
function tashkentMinuteOf(now: Date): number {
  const localMs = now.getTime() + OFFSET_MS;
  const dayMs = DAY_MINUTES * MINUTE_MS;
  return Math.floor((((localMs % dayMs) + dayMs) % dayMs) / MINUTE_MS);
}

function inWindow(minute: number, window: QuietWindow): boolean {
  const { startMinute, endMinute } = window;
  return startMinute < endMinute
    ? minute >= startMinute && minute < endMinute
    : minute >= startMinute || minute < endMinute;
}

/**
 * Inside the quiet hours: the moment they end (the next `endMinute` in Tashkent time, at :00 s);
 * outside them (or without a window): null.
 */
export function quietUntil(now: Date, window: QuietWindow | null): Date | null {
  if (window === null) return null;
  const minute = tashkentMinuteOf(now);
  if (!inWindow(minute, window)) return null;
  const ahead = (window.endMinute - minute + DAY_MINUTES) % DAY_MINUTES;
  const minuteStartMs = Math.floor(now.getTime() / MINUTE_MS) * MINUTE_MS;
  return new Date(minuteStartMs + ahead * MINUTE_MS);
}
