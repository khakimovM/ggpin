// P11-S6 round 6 (SA R5-2): how many distinct row-less owner alerts of one source and kind the api
// renders per api hour (NotifyRouter, `notify:cap:*`). The limit is max(6, 2 x the honest hourly
// maximum of the producer): twice, because refs of the hour before and after (± 1, the period
// rule) can land in one api hour after a backlog. A retry of the same job never takes a second slot
// (the cap counts job ids). The honest maxima, from the producers:
//   bankChatAnomaly        6  bank-chat-anomaly.ts: one per bot (2) and reason (3) an hour
//   listenerStopped        6  bank-feed-listener.ts: one per stop reason (6) an hour
//   foreignChat            2  one per bot an hour
//   fragmentSessionDead    2  fragment-keepalive.service.ts: one per dead session (a dead session
//   fragmentSessionRestored 2   is re-imported at most a time or two an hour)
//   fragmentAdapterDown    3  fragment-alerts.ts: one per cause (SHAPE, PAYEE, CONFIG) and UTC day
//   newAuthorization       3  authorizations-watch.ts: one per new Telegram session (rare)
//   listenerDown           1  listener-alerts.ts: one per outage an hour
//   accountBound           1  listener-start.ts: one per hour
//   authorizationsBaseline 1  authorizations-watch.ts: one per hour, only with no baseline
//   reconcileOk / reconcileMismatch / reconcileFailed  1  one per Tashkent day (retries reuse it)
//   rewardsSettingsInvalid 2  delivery-reward-effects.ts (phase 10 S3): one per Tashkent day of the
//                             decision; the reconciler's reward step may replay yesterday's
//   priceSourceRefused    18  price-alert.queue.ts (K1/K2): one per scope and cause an hour, and
//                             only these pairs exist: TONUSDT 5, USDTUZS 5, TONUZS 1, CLOCK 1, COST 3,
//                             BUYPIN 3 (BOUNDS, JUMP, EMPTY: buypin-cost.source.ts)
//   supplierAdapterDown    6  buypin-health.ts (D-108): one per cause an hour at most
//   supplierLowBalance     1  buypin-health.ts: one per supplier an hour at most
//   supplierTariffExpiring 2  buypin-health.ts: one per plan and UTC day
//   tonDailyLimit          1  ton-notices heldNotices (K6): one per Tashkent day of the hold
//   tonBounceUnverified    1  late-facts.step (K4 review 2): one per hour of the reconciler's look

/** The honest hourly maximum of each row-less worker alert (unit test: every row-less kind). */
export const ROWLESS_HONEST_HOURLY_MAX: Readonly<Record<string, number>> = Object.freeze({
  bankChatAnomaly: 6,
  listenerStopped: 6,
  foreignChat: 2,
  fragmentSessionDead: 2,
  fragmentSessionRestored: 2,
  fragmentAdapterDown: 3,
  newAuthorization: 3,
  listenerDown: 1,
  accountBound: 1,
  authorizationsBaseline: 1,
  reconcileOk: 1,
  reconcileMismatch: 1,
  reconcileFailed: 1,
  rewardsSettingsInvalid: 2,
  priceSourceRefused: 18,
  supplierAdapterDown: 6,
  supplierLowBalance: 1,
  supplierTariffExpiring: 2,
  tonDailyLimit: 1,
  tonBounceUnverified: 1,
});

/** The floor of every limit. */
export const ROWLESS_MIN_HOURLY_LIMIT = 6;

/** How many distinct jobs of this row-less kind the api renders per source and api hour. */
export function rowlessHourlyLimit(kind: string): number {
  const honest = ROWLESS_HONEST_HOURLY_MAX[kind] ?? 0;
  return Math.max(ROWLESS_MIN_HOURLY_LIMIT, 2 * honest);
}
