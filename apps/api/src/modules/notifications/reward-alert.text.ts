import {
  REWARD_ALERT_KEYS,
  REWARD_ALERT_PARAMS,
  parseRewardAlertDay,
  type RewardAlertKind,
} from '@repo/shared';
import { translate } from '../../common/i18n/translate';

const OWNER_LOCALE = 'uz' as const;
const UNKNOWN = '?';

/** `yyyymmdd` as the owner reads a date (`dd.mm.yyyy`); anything else stays `?`. */
function dayText(refId: string): string {
  const day = parseRewardAlertDay(refId);
  return day === null ? UNKNOWN : `${day.slice(6, 8)}.${day.slice(4, 6)}.${day.slice(0, 4)}`;
}

/**
 * The owner alerts of the delivery rewards (phase 10 S3, `alerts.rewards.*`), in Uzbek. Built from
 * the refId alone (the Tashkent day of the delivery): nothing is read from the database, so the
 * same text serves the notify consumer and its last-attempt fallback. Exactly the declared
 * placeholders (REWARD_ALERT_PARAMS).
 */
export function rewardAlertText(alert: RewardAlertKind, refId: string): string {
  const known: Record<string, string> = { day: dayText(refId) };
  const params = Object.fromEntries(
    REWARD_ALERT_PARAMS[alert].map((name) => [name, known[name] ?? UNKNOWN]),
  );
  return translate(OWNER_LOCALE, REWARD_ALERT_KEYS[alert], params);
}
