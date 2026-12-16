import { parseSupplierAlertRef, type SupplierAlertKind } from '@repo/shared';
import { translate } from '../../common/i18n/translate';

const OWNER_LOCALE = 'uz' as const;

/**
 * What a game supplier's alert says (D-108, shared supplier-alerts.ts): the supplier's name and the
 * cause or plan as a label, all from the refId. No row is read, so the owner-alert fallback
 * (database down) prints the same; a refId of another shape leaves the `?` of the renderer.
 */
export function supplierAlertParams(
  alert: SupplierAlertKind,
  refId: string,
): Record<string, string> {
  const ref = parseSupplierAlertRef(alert, refId);
  if (ref === null) return {};
  if (ref.detail === null) return { supplier: ref.supplier };
  const group = alert === 'supplierTariffExpiring' ? 'supplierTariff' : 'supplierCause';
  const name = alert === 'supplierTariffExpiring' ? 'tariff' : 'cause';
  return {
    supplier: ref.supplier,
    [name]: translate(OWNER_LOCALE, `alerts.${group}.${ref.detail}`),
  };
}
