import {
  PRICE_ALERT_KEYS,
  PRICE_ALERT_PARAMS,
  parsePriceAlertRef,
  type PriceAlertKind,
} from '@repo/shared';
import { translate } from '../../common/i18n/translate';

const OWNER_LOCALE = 'uz' as const;
const UNKNOWN = '?';

/**
 * The owner alerts of the live price sources (K1/K2, `alerts.price.*`), in Uzbek. Built from the
 * refId alone (`<scope>_<cause>_<hour>`, pricing/price-alerts.ts): nothing is read from the
 * database, so the same text serves the notify consumer and its last-attempt fallback. Exactly the
 * declared placeholders (PRICE_ALERT_PARAMS); a refId of another shape prints `?`.
 */
export function priceAlertText(alert: PriceAlertKind, refId: string): string {
  const ref = parsePriceAlertRef(refId);
  const known: Record<string, string> = ref === null ? {} : { scope: ref.scope, cause: ref.cause };
  const params = Object.fromEntries(
    PRICE_ALERT_PARAMS[alert].map((name) => [name, known[name] ?? UNKNOWN]),
  );
  return translate(OWNER_LOCALE, PRICE_ALERT_KEYS[alert], params);
}
