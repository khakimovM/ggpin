import {
  BOUNCE_UNVERIFIED_ALERT_AFTER_MS,
  EPISODE_HOUR_MS,
  HELD_REASON_LABEL_KEYS,
  heldAlertHourText,
  parseBounceUnverifiedRef,
  parseHeldAlertRef,
  tashkentDayRefText,
  type OrderStatusReason,
} from '@repo/shared';
import { translate } from '../../common/i18n/translate';

const OWNER_LOCALE = 'uz' as const;

type Params = Record<string, string | number>;

/** A HELD reason as a label; another code as itself (our closed enum); none as `-`. */
export function heldReasonText(reason: string | null): string {
  if (reason === null) return '-';
  const key = Object.entries(HELD_REASON_LABEL_KEYS).find(([code]) => code === reason)?.[1];
  return key === undefined
    ? reason
    : translate(OWNER_LOCALE, `alerts.fulfillment.heldReason.${key}`);
}

/**
 * What a grouped `held` / `tonDailyLimit` refId says by itself (K6, worker heldNotices): the
 * reason and the Tashkent hour, or the Tashkent day. No row is read, so the owner-alert fallback
 * (database down) prints the same; `reason` is the hold reason whose live count the full text adds
 * (`{count}`), null when the refId is not that shape (the text then shows `?`).
 */
export function groupedHoldRefParams(
  alert: 'held' | 'tonDailyLimit',
  refId: string,
): { readonly params: Params; readonly reason: OrderStatusReason | null } {
  if (alert === 'tonDailyLimit') {
    const day = tashkentDayRefText(refId);
    return day === null ? { params: {}, reason: null } : { params: { day }, reason: 'LIMIT_DAILY' };
  }
  const held = parseHeldAlertRef(refId);
  if (held === null) return { params: {}, reason: null };
  const params = { reason: heldReasonText(held.reason), hour: heldAlertHourText(held.hour) };
  return { params, reason: held.reason };
}

/**
 * The grouped `tonBounceUnverified` refId (K4 review finding 2): the hour of the reconciler's look
 * as the owner reads it (Tashkent), and the threshold in hours. No row is read (the fallback
 * prints the same); a refId of another shape leaves `hour` to the `?` of the renderer.
 */
export function bounceUnverifiedRefParams(refId: string): Params {
  const hours = BOUNCE_UNVERIFIED_ALERT_AFTER_MS / EPISODE_HOUR_MS;
  const hour = parseBounceUnverifiedRef(refId);
  return hour === null ? { hours } : { hour: heldAlertHourText(hour), hours };
}
