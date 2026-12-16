import { SUPPLIER_SKU_MAX_LENGTH } from '../pricing/supplier-sku';
import { adminSingleLine } from './admin-common-schemas';

/**
 * The supplier's own id of the package as the panel writes it; null: none. It ends up in the
 * supplier's URLs, so only letters, digits, `-`, `_`, `.` and at most one `/` between two parts
 * (D-108 form `<game>/<product id>`); no part starts with `.` and `..` is nowhere (D-109 (4)).
 * Reads (`AdminSkuSchema`) take any stored text.
 */
export const AdminSupplierSkuSchema = adminSingleLine(SUPPLIER_SKU_MAX_LENGTH)
  .regex(/^(?!.*\.\.)[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)?$/)
  .nullable();
