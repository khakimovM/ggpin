// Error codes and HTTP statuses: docs/04-API-CONTRACT.md "Xato kodlari" (+ D-24).
// `message` on the wire is the i18n key `errors.<CODE>`; the text lives in packages/i18n.
import { z } from 'zod';

export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'UNAUTHORIZED',
  'INITDATA_INVALID',
  'INITDATA_EXPIRED',
  'TOKEN_REUSE_DETECTED',
  'USER_BLOCKED',
  'PURCHASE_FROZEN',
  // Closed beta (D-73 (12)): the caller is not on the allowlist of a money entry point.
  'BETA_CLOSED',
  'NOT_FOUND',
  'IDEMPOTENCY_CONFLICT',
  // Admin action on an order whose state changed meanwhile (phase 9, D-63 (2)).
  'ORDER_STATE_CONFLICT',
  // Admin bulk markup: the product's packages are not what the admin saw (nothing written).
  'CATALOG_CHANGED',
  'QUOTE_EXPIRED',
  'QUOTE_ALREADY_USED',
  'PAYLOAD_TOO_LARGE',
  'INSUFFICIENT_BALANCE',
  'RECIPIENT_NOT_FOUND',
  'RECIPIENT_INVALID',
  'RECIPIENT_HAS_PREMIUM',
  'PRODUCT_UNAVAILABLE',
  'OUT_OF_STOCK',
  'QTY_OUT_OF_RANGE',
  'TOPUP_AMOUNT_OUT_OF_RANGE',
  'TOPUP_ALREADY_PENDING',
  'CODE_INVALID',
  'CODE_EXPIRED',
  'CODE_ALREADY_USED',
  'NOT_ENOUGH_COINS',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'FULFILLMENT_UNAVAILABLE',
  'RECIPIENT_CHECK_UNAVAILABLE',
  'PRICE_UNAVAILABLE',
  'PAYMENT_METHOD_UNAVAILABLE',
  // An admin write past its server deadline: nothing written, the key stays free (9-B M-1).
  'ADMIN_DEADLINE_EXCEEDED',
] as const;

export const errorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof errorCodeSchema>;

// Record<ErrorCode, …> makes adding a code without a status a compile error.
export const ERROR_HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  INITDATA_INVALID: 401,
  INITDATA_EXPIRED: 401,
  TOKEN_REUSE_DETECTED: 401,
  USER_BLOCKED: 403,
  PURCHASE_FROZEN: 403,
  BETA_CLOSED: 403,
  NOT_FOUND: 404,
  IDEMPOTENCY_CONFLICT: 409,
  ORDER_STATE_CONFLICT: 409,
  CATALOG_CHANGED: 409,
  QUOTE_EXPIRED: 410,
  QUOTE_ALREADY_USED: 409,
  PAYLOAD_TOO_LARGE: 413,
  INSUFFICIENT_BALANCE: 422,
  RECIPIENT_NOT_FOUND: 422,
  RECIPIENT_INVALID: 422,
  RECIPIENT_HAS_PREMIUM: 422,
  PRODUCT_UNAVAILABLE: 422,
  OUT_OF_STOCK: 422,
  QTY_OUT_OF_RANGE: 422,
  TOPUP_AMOUNT_OUT_OF_RANGE: 422,
  TOPUP_ALREADY_PENDING: 409,
  CODE_INVALID: 422,
  CODE_EXPIRED: 422,
  CODE_ALREADY_USED: 422,
  NOT_ENOUGH_COINS: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  FULFILLMENT_UNAVAILABLE: 503,
  RECIPIENT_CHECK_UNAVAILABLE: 503,
  PRICE_UNAVAILABLE: 503,
  PAYMENT_METHOD_UNAVAILABLE: 503,
  ADMIN_DEADLINE_EXCEEDED: 503,
};

/** The wire `message` for an error: the i18n key, never user-facing text. */
export function errorMessageKey(code: ErrorCode): `errors.${ErrorCode}` {
  return `errors.${code}`;
}
