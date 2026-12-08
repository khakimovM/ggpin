import type { FragmentRecordArgs } from './fragment-record-args';
import { RecordUsageError, USERNAME_RE } from './fragment-record-usage';

// The gift options of `fragment:record`: --gift-recipient, its names, and the quantities its steps
// ask for (--gift-stars, --gift-months, owner 2026-12-08: record the comment of 1000+ Stars and of
// 6 / 12 months Premium, still money-free). Checked before any request.

/** --gift-stars: the default (the recorded 50) and the bounds of the Stars quantity asked for. */
export const GIFT_STARS_DEFAULT = 50;
export const GIFT_STARS_MIN = 50;
export const GIFT_STARS_MAX = 1_000_000;
/** --gift-months: the default (the recorded 3) and the only terms sold. */
export const GIFT_MONTHS_DEFAULT = 3;
const GIFT_MONTHS: readonly string[] = ['3', '6', '12'];

export interface GiftValues {
  readonly 'gift-recipient'?: string | undefined;
  readonly 'gift-recipient-name'?: string[] | undefined;
  readonly 'gift-stars'?: string | undefined;
  readonly 'gift-months'?: string | undefined;
  readonly 'ref-repeat-check'?: boolean | undefined;
}

type GiftArgs = Pick<
  FragmentRecordArgs,
  'giftRecipient' | 'giftRecipientNames' | 'giftStars' | 'giftMonths' | 'refRepeatCheck'
>;

/**
 * --gift-recipient and its --gift-recipient-name values: another account that agreed to have the
 * purchase steps prepared for it (production sends to others, myself=false). Like the holder,
 * its names must be known to be redacted and are checked against the answers. It may be the
 * same account as --premium-holder.
 */
function giftRecipientArgs(
  rawGift: string | undefined,
  rawNames: string[] | undefined,
  owner: string,
  confirmNoPayment: boolean,
): Pick<GiftArgs, 'giftRecipient' | 'giftRecipientNames'> {
  const giftRecipientNames = (rawNames ?? []).map((n) => n.trim());
  if (rawGift === undefined) {
    if (giftRecipientNames.length > 0) {
      throw new RecordUsageError('--gift-recipient-name needs --gift-recipient');
    }
    return {};
  }
  const giftRecipient = USERNAME_RE.exec(rawGift)?.[1];
  if (giftRecipient === undefined) {
    throw new RecordUsageError('--gift-recipient must be a Telegram username');
  }
  if (!confirmNoPayment) {
    throw new RecordUsageError('--gift-recipient needs --confirm-no-payment');
  }
  if (giftRecipient.toLowerCase() === owner.toLowerCase()) {
    throw new RecordUsageError('--gift-recipient must be another account than --username');
  }
  if (giftRecipientNames.length === 0) {
    throw new RecordUsageError(
      '--gift-recipient needs --gift-recipient-name (their display name, to redact it)',
    );
  }
  if (giftRecipientNames.some((n) => [...n].length < 3)) {
    throw new RecordUsageError('--gift-recipient-name is too short');
  }
  return { giftRecipient, giftRecipientNames };
}

/** --gift-stars / --gift-months: only with --gift-recipient; digits in range, or one of 3/6/12. */
function giftQuantities(values: GiftValues): { giftStars: number; giftMonths: number } {
  const stars = values['gift-stars'];
  let giftStars = GIFT_STARS_DEFAULT;
  if (stars !== undefined) {
    const n = /^[0-9]{1,7}$/.test(stars) ? Number.parseInt(stars, 10) : Number.NaN;
    if (!(n >= GIFT_STARS_MIN && n <= GIFT_STARS_MAX)) {
      throw new RecordUsageError('--gift-stars must be a whole number from 50 to 1000000');
    }
    giftStars = n;
  }
  const months = values['gift-months'];
  if (months !== undefined && !GIFT_MONTHS.includes(months)) {
    throw new RecordUsageError('--gift-months must be 3, 6 or 12');
  }
  return {
    giftStars,
    giftMonths: months === undefined ? GIFT_MONTHS_DEFAULT : Number.parseInt(months, 10),
  };
}

/** Every gift option at once; without --gift-recipient no gift field exists (the run is as before). */
export function giftArgs(values: GiftValues, owner: string, confirmNoPayment: boolean): GiftArgs {
  const recipient = giftRecipientArgs(
    values['gift-recipient'],
    values['gift-recipient-name'],
    owner,
    confirmNoPayment,
  );
  if (recipient.giftRecipient === undefined) {
    if (values['gift-stars'] !== undefined || values['gift-months'] !== undefined) {
      throw new RecordUsageError('--gift-stars and --gift-months need --gift-recipient');
    }
    if (values['ref-repeat-check'] === true) {
      throw new RecordUsageError('--ref-repeat-check needs --gift-recipient');
    }
    return recipient;
  }
  const repeat = values['ref-repeat-check'] === true ? { refRepeatCheck: true } : {};
  return { ...recipient, ...giftQuantities(values), ...repeat };
}
