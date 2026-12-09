import { z } from 'zod';

/**
 * A comma-separated list of numeric Telegram ids ("" = empty list), parsed to BigInt. Shared by
 * ADMIN_TELEGRAM_IDS and BETA_ALLOWLIST_TELEGRAM_IDS so both read the same way.
 */
export const telegramIdList = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s !== ''),
  )
  .pipe(
    z.array(z.string().regex(/^\d+$/, 'must be a comma-separated list of numeric Telegram ids')),
  )
  .transform((ids): readonly bigint[] => ids.map((id) => BigInt(id)));
