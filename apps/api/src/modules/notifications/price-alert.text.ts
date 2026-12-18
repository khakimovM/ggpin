import {
  FX_MAX_AGE_MS,
  PRICE_ALERT_FALLBACK_KEY,
  parsePriceAlertRef,
  priceAlertKey,
  type PriceAlertKind,
  type PriceAlertScope,
} from '@repo/shared';
import { translate } from '../../common/i18n/translate';

const OWNER_LOCALE = 'uz' as const;
const UNKNOWN = '?';

/** FX and cost rows live equally long (COST_MAX_AGE_MS is the same figure). */
const MINUTES = FX_MAX_AGE_MS / 60_000;

interface RateText {
  readonly rate: string;
  readonly pair: string;
  readonly affected: 'ton' | 'all';
}

/**
 * What an unusable rate switches off, and which pair the owner confirms: Stars and Premium cost
 * TON; everything needs USDT_UZS. TON_UZS is derived, so it is confirmed through TON_USDT.
 */
const RATE: Readonly<Partial<Record<PriceAlertScope, RateText>>> = {
  TONUSDT: { rate: 'TON/USDT', pair: 'TON/USDT', affected: 'ton' },
  USDTUZS: { rate: 'USDT/UZS', pair: 'USDT/UZS', affected: 'all' },
  TONUZS: { rate: 'TON/UZS', pair: 'TON/USDT', affected: 'ton' },
};

/**
 * The owner alerts of the live price sources (K1/K2, `alerts.price.*`), in Uzbek: what happened,
 * what stops and what to do. Built from the refId alone (`<scope>_<cause>_<hour>`,
 * pricing/price-alerts.ts): nothing is read from the database, so the same text serves the notify
 * consumer and its last-attempt fallback. The jump limit is not named by its figure: the owner can
 * change it (FxJumpLimit), and the refId does not say which one was in force. A refId of another
 * shape prints the general text with `?`.
 */
export function priceAlertText(_alert: PriceAlertKind, refId: string): string {
  const ref = parsePriceAlertRef(refId);
  if (ref === null) {
    return translate(OWNER_LOCALE, PRICE_ALERT_FALLBACK_KEY, {
      scope: UNKNOWN,
      cause: UNKNOWN,
    });
  }
  const rate = RATE[ref.scope];
  return translate(OWNER_LOCALE, priceAlertKey(ref.scope, ref.cause), {
    scope: ref.scope,
    cause: ref.cause,
    minutes: MINUTES,
    ...(rate === undefined
      ? {}
      : {
          rate: rate.rate,
          pair: rate.pair,
          affected: translate(OWNER_LOCALE, `alerts.price.affected.${rate.affected}`),
        }),
  });
}
