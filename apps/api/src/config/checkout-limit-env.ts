import { z } from 'zod';

// K7: the API's copy of the worker's TON_MAX_PER_ORDER_NANO (not a secret: a limit). A quote, a
// catalog price and a checkout of a pack whose TON cost is above it are refused, so the order is
// never paid only to be HELD by the worker. Preflight (deploy/vps/preflight-envfacts.py, run by
// preflight-compose.sh on the rendered compose config) fails unless the api and the worker hold the
// same digits. The default equals the worker's dry-run default; production must set it explicitly
// (checkoutLimitProblems).
const DEFAULT_CHECKOUT_MAX_TON_NANO = '50000000000';

export const checkoutLimitShape = {
  CHECKOUT_MAX_TON_NANO: z
    .string()
    .regex(/^[1-9]\d*$/, 'must be a positive integer (nanotons) written with digits only')
    .default(DEFAULT_CHECKOUT_MAX_TON_NANO)
    .transform((v) => BigInt(v)),
};

/** Production problems of the raw (blank-stripped) env; names only, never values. */
export function checkoutLimitProblems(
  clean: Readonly<Record<string, string | undefined>>,
): string[] {
  if (clean['CHECKOUT_MAX_TON_NANO'] !== undefined) return [];
  return [
    'CHECKOUT_MAX_TON_NANO: is required in production (the same value as the worker TON_MAX_PER_ORDER_NANO)',
  ];
}
