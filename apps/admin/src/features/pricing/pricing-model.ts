import type { ADMIN_SETTING_KEYS } from '@repo/shared';

export type SettingKey = (typeof ADMIN_SETTING_KEYS)[number];

/** The cards of the settings screen (AdminOps.dc.html `pricing`), in reading order. */
export const SETTING_GROUPS: readonly {
  id: 'topup' | 'price' | 'admin';
  keys: readonly SettingKey[];
}[] = [
  {
    id: 'topup',
    keys: [
      'TOPUP_MIN_TIYIN',
      'TOPUP_MAX_TIYIN',
      'TOPUP_STEP_TIYIN',
      'TOPUP_DAILY_MAX_TIYIN',
      'TOPUP_NEW_ACCOUNT_DAILY_MAX_TIYIN',
    ],
  },
  {
    id: 'price',
    keys: ['PRICE_TOLERANCE_BPS', 'QUOTE_TTL_MS', 'FX_MAX_AGE_MS', 'FX_MAX_JUMP_BPS'],
  },
  {
    id: 'admin',
    keys: [
      'ADMIN_CONFIRM_THRESHOLD_TIYIN',
      'ADMIN_OPERATOR_REFUND_MAX_TIYIN',
      'ADMIN_MANUAL_CREDIT_DAILY_CAP_TIYIN',
      'ADMIN_OTP_DAILY_MAX',
    ],
  },
];

const SCALE = 6;

/** A decimal rate ("12655.5") as an integer of millionths, so the chart never parses floats. */
export function scaledRate(rate: string): bigint {
  const [whole = '0', fraction = ''] = rate.split('.');
  return BigInt(whole + fraction.padEnd(SCALE, '0').slice(0, SCALE));
}
