// The ONE format rule of a supplier API key (D-120): the admin SPA checks it before it seals a key,
// the worker checks it again after it opens one (and for the file key, buypin-env.ts). A key is
// printable ASCII without spaces, 16..512 characters, and no placeholder. Never returns the key.
import { placeholderReason } from '../env-secrets';
import { BUYPIN_ADAPTER } from '../fulfillment/supplier-codes';

export const SUPPLIER_KEY_MIN_LENGTH = 16;
export const SUPPLIER_KEY_MAX_LENGTH = 512;
const KEY_CHARS = /^[\x21-\x7e]+$/;

/**
 * The suppliers whose key the panel manages. Each is its `ProductRoute.adapter` code; the
 * database names the same list (SupplierCredential_supplier_check), so a new one needs a migration.
 */
export const SUPPLIER_KEY_SUPPLIERS = [BUYPIN_ADAPTER] as const;
export type SupplierKeySupplier = (typeof SUPPLIER_KEY_SUPPLIERS)[number];

/** Why `text` is not a usable key, in words for a log or an error; null when it is one. */
export function supplierKeyProblem(text: string): string | null {
  const placeholder = placeholderReason(text, null);
  if (placeholder !== null) return placeholder;
  if (!KEY_CHARS.test(text)) return 'holds a space or a character that is not printable ASCII';
  if (text.length < SUPPLIER_KEY_MIN_LENGTH || text.length > SUPPLIER_KEY_MAX_LENGTH) {
    return 'has a wrong length';
  }
  return null;
}

/** The last 4 characters the panel shows: only of a key that passed `supplierKeyProblem`. */
export function supplierKeyLast4(text: string): string | null {
  return supplierKeyProblem(text) === null ? text.slice(-4) : null;
}
