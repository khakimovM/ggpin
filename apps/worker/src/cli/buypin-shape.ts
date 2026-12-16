import type { BuypinCall } from '../adapters/buypin/buypin-http';

// What `buypin:record` may write of an answer: its SHAPE. Field names stay; a value stays only when
// its field is in the list below for that call, everything else (ids, names, emails, the balance,
// player ids, dates, codes) becomes a pattern. Default deny: a field BuyPin adds later is masked.

/** What the recorder asks; the reads that follow a paid order are not for it. */
export type RecordedCall = Exclude<BuypinCall, { op: 'ORDER_LIST' | 'ORDER_STATUS' }>;

const KEPT: Readonly<Record<RecordedCall['op'], ReadonlySet<string>>> = {
  ME: new Set(['success', 'has_active_tariff', 'has_active_validation_tariff', 'currency']),
  // The public part of a price list; the prices are our own under the key, so they are masked.
  PRODUCTS: new Set([
    'success',
    'id',
    'name',
    'currency',
    'is_active',
    'stock',
    'fulfillment',
    'delivery_note',
  ]),
  VALIDATE_PLAYER: new Set(['success']),
  ORDERS: new Set(['success', 'status', 'currency']),
};

/**
 * The text of an error body (`success: false`) is what we need to learn (the two meanings of a 422); a
 * success message may greet the player by name, so it stays masked.
 */
const ERROR_TEXT = 'message';

const MAX_PATTERN = 48;

/** `S1-8F2KQ7` -> `<text A9-9A9AA9>`: letters, digits and a few separators, nothing of the value. */
function patternOf(text: string): string {
  const pattern = [...text.slice(0, MAX_PATTERN)]
    .map((c) => {
      if (/\p{Nd}/u.test(c)) return '9';
      if (/\p{Lu}/u.test(c)) return 'A';
      if (/\p{L}/u.test(c)) return 'a';
      return /[-_:./+@ ]/.test(c) ? c : '?';
    })
    .join('');
  return `<text ${pattern}${text.length > MAX_PATTERN ? '...' : ''}>`;
}

function numberShape(value: number): string {
  const fraction = /\.(\d+)$/.exec(String(value))?.[1] ?? '';
  return `<number${fraction === '' ? '' : `, ${String(fraction.length)} decimals`}>`;
}

/** Does `text` hold one of the values, in any letter case? */
export function holdsAny(text: string, values: readonly string[]): boolean {
  const lower = text.toLowerCase();
  return values.some((value) => value !== '' && lower.includes(value.toLowerCase()));
}

/** `secrets`: the player id, zone and name of this very run, hidden even inside a kept text. */
export function shapeOf(
  op: RecordedCall['op'],
  value: unknown,
  secrets: readonly string[],
  field: string | null = null,
  inError = false,
): unknown {
  if (Array.isArray(value))
    return value.map((row: unknown) => shapeOf(op, row, secrets, field, inError));
  if (typeof value === 'object' && value !== null) {
    const failed = 'success' in value && value.success === false;
    return Object.fromEntries(
      Object.entries(value).map(([key, inner]) => [key, shapeOf(op, inner, secrets, key, failed)]),
    );
  }
  if (value === null || typeof value === 'boolean') return value;
  const kept = field !== null && (KEPT[op].has(field) || (inError && field === ERROR_TEXT));
  if (typeof value === 'number') return kept ? value : numberShape(value);
  if (typeof value !== 'string') return '<missing>';
  return kept && !holdsAny(value, secrets) ? value : patternOf(value);
}
