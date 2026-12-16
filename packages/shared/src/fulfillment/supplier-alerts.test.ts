import { describe, expect, it } from 'vitest';
import {
  SUPPLIER_DOWN_CAUSES,
  parseSupplierAlertRef,
  supplierDownRef,
  supplierLowBalanceRef,
  supplierTariffRef,
} from './supplier-alerts';

const NOW = Date.parse('2026-12-15T12:30:00Z');

describe('supplier alert refs', () => {
  it('each ref names its supplier, cause and period, and reads back', () => {
    for (const cause of SUPPLIER_DOWN_CAUSES) {
      const refId = supplierDownRef('BUYPIN', cause, NOW);
      expect(parseSupplierAlertRef('supplierAdapterDown', refId)).toEqual({
        supplier: 'BuyPin',
        detail: cause,
      });
    }
    const balance = supplierLowBalanceRef('BUYPIN', NOW);
    expect(parseSupplierAlertRef('supplierLowBalance', balance)).toEqual({
      supplier: 'BuyPin',
      detail: null,
    });
    const tariff = supplierTariffRef('BUYPIN', 'VALIDATION', NOW);
    expect(tariff).toBe('BUYPIN_VALIDATION_20802');
    expect(parseSupplierAlertRef('supplierTariffExpiring', tariff)?.detail).toBe('VALIDATION');
  });

  it('one ref per hour (down, balance) and per UTC day (plan)', () => {
    const inAnHour = NOW + 3_600_000;
    expect(supplierDownRef('BUYPIN', 'AUTH', NOW + 1)).toBe(supplierDownRef('BUYPIN', 'AUTH', NOW));
    expect(supplierLowBalanceRef('BUYPIN', inAnHour)).not.toBe(
      supplierLowBalanceRef('BUYPIN', NOW),
    );
    expect(supplierTariffRef('BUYPIN', 'RESELLER', inAnHour)).toBe(
      supplierTariffRef('BUYPIN', 'RESELLER', NOW),
    );
  });

  it('another supplier, cause or shape is not read', () => {
    expect(parseSupplierAlertRef('supplierAdapterDown', 'MOOGOLD_AUTH_1')).toBeNull();
    expect(parseSupplierAlertRef('supplierAdapterDown', 'BUYPIN_OTHER_1')).toBeNull();
    expect(parseSupplierAlertRef('supplierTariffExpiring', 'BUYPIN_AUTH_1')).toBeNull();
    expect(parseSupplierAlertRef('supplierLowBalance', 'x BUYPIN_1')).toBeNull();
  });
});
