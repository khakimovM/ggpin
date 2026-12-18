// Owner alerts of the B2B game suppliers (docs/06, D-108): the supplier's balance, tariff and API
// key. Built from the refId alone (no row is read): the supplier's adapter code, the cause and the
// hour or UTC day. The balance itself is never in a job or a text, only that it is under the limit.
import { EPISODE_HOUR_MS, EPISODE_PERIOD_MS } from '../episode-periods';
import { BUYPIN_ADAPTER } from './supplier-codes';

export const SUPPLIER_ALERT_KINDS = [
  // The supplier cannot be used now (the cause is in the refId): its products are not sold.
  'supplierAdapterDown',
  // Our prepaid balance at the supplier is under the configured minimum or does not cover an order.
  'supplierLowBalance',
  // A paid plan of ours at the supplier ends within SUPPLIER_TARIFF_WARNING_MS.
  'supplierTariffExpiring',
] as const;
export type SupplierAlertKind = (typeof SUPPLIER_ALERT_KINDS)[number];

/** ProductRoute.adapter code -> the supplier's name in the text. */
export const SUPPLIER_ALERT_NAMES = Object.freeze({ [BUYPIN_ADAPTER]: 'BuyPin' } as const);
export type AlertedSupplier = keyof typeof SUPPLIER_ALERT_NAMES;

/** The plans we pay a supplier for: the reseller prices and the player name check. */
export const SUPPLIER_TARIFFS = ['RESELLER', 'VALIDATION'] as const;
export type SupplierTariff = (typeof SUPPLIER_TARIFFS)[number];

/**
 * Why a supplier is down: a plan is missing or over (RESELLER, VALIDATION), the API key was refused
 * (AUTH), an answer of a shape we do not know (SHAPE), no answer for too long (UNREACHABLE), purchase
 * after purchase was refused or got no clear answer although the account looks fine (PURCHASE).
 * D-120: no key at all, or the panel revoked it (NO_KEY); the panel's key did not open or is no
 * key (KEY_INVALID).
 */
export const SUPPLIER_DOWN_CAUSES = [
  ...SUPPLIER_TARIFFS,
  'AUTH',
  'SHAPE',
  'UNREACHABLE',
  'PURCHASE',
  'NO_KEY',
  'KEY_INVALID',
] as const;
export type SupplierDownCause = (typeof SUPPLIER_DOWN_CAUSES)[number];

/** How long before its end a plan is announced as expiring (owner, D-108: 3 days). */
export const SUPPLIER_TARIFF_WARNING_MS = 3 * 24 * 60 * 60 * 1000;

const hourOf = (nowMs: number): string => String(Math.floor(nowMs / EPISODE_HOUR_MS));
const dayOf = (nowMs: number): string => String(Math.floor(nowMs / EPISODE_PERIOD_MS.abandoned));

/** `<supplier>_<cause>_<hour>`. */
export function supplierDownRef(
  supplier: AlertedSupplier,
  cause: SupplierDownCause,
  nowMs: number,
): string {
  return `${supplier}_${cause}_${hourOf(nowMs)}`;
}

/** `<supplier>_<hour>`. */
export function supplierLowBalanceRef(supplier: AlertedSupplier, nowMs: number): string {
  return `${supplier}_${hourOf(nowMs)}`;
}

/** `<supplier>_<plan>_<UTC day>`: one per plan and day. */
export function supplierTariffRef(
  supplier: AlertedSupplier,
  tariff: SupplierTariff,
  nowMs: number,
): string {
  return `${supplier}_${tariff}_${dayOf(nowMs)}`;
}

const SUPPLIER = `(?<supplier>${Object.keys(SUPPLIER_ALERT_NAMES).join('|')})`;

/** The refId pattern of each alert (notify-worker-refs.ts: `ph` is an hour, `pd` a UTC day). */
export const SUPPLIER_ALERT_REF_SOURCES: Readonly<Record<SupplierAlertKind, string>> =
  Object.freeze({
    supplierAdapterDown: `${SUPPLIER}_(?<detail>${SUPPLIER_DOWN_CAUSES.join('|')})_(?<ph>\\d{1,10})`,
    supplierLowBalance: `${SUPPLIER}_(?<ph>\\d{1,10})`,
    supplierTariffExpiring: `${SUPPLIER}_(?<detail>${SUPPLIER_TARIFFS.join('|')})_(?<pd>\\d{1,12})`,
  });

/** The supplier's name and the cause / plan code of a refId, or null for another shape. */
export function parseSupplierAlertRef(
  alert: SupplierAlertKind,
  refId: string,
): { readonly supplier: string; readonly detail: SupplierDownCause | null } | null {
  const groups = new RegExp(`^${SUPPLIER_ALERT_REF_SOURCES[alert]}$`).exec(refId)?.groups;
  const name = Object.entries(SUPPLIER_ALERT_NAMES).find(([code]) => code === groups?.supplier);
  if (name === undefined) return null;
  const detail = SUPPLIER_DOWN_CAUSES.find((cause) => cause === groups?.detail);
  return { supplier: name[1], detail: detail ?? null };
}
