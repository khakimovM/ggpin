import type { CatalogProductDetail, InputField } from '@repo/shared';

export type DigitsField = Extract<InputField, { type: 'digits' }>;
type TelegramField = Extract<InputField, { type: 'tgUsername' }>;

/**
 * Which recipient form a product gets, read off its `inputSchema`: one Telegram username, or a
 * game account (a player id, with a zone in some games). The order of `fields` is the schema's:
 * it is the only order there is (a stored recipient's keys come back from JSONB in any order).
 */
export type RecipientFormSpec =
  { kind: 'telegram'; field: TelegramField } | { kind: 'game'; fields: readonly DigitsField[] };

/** The catalog's `label` of a game field -> its texts under `fields.*`, kept as typed keys. */
const GAME_FIELD_TEXT = new Map([
  ['fields.playerId', { label: 'playerId', placeholder: 'playerIdPlaceholder' }],
  ['fields.userId', { label: 'userId', placeholder: 'userIdPlaceholder' }],
  ['fields.zone', { label: 'zone', placeholder: 'zonePlaceholder' }],
] as const);

type GameLabel = typeof GAME_FIELD_TEXT extends Map<infer Key, unknown> ? Key : never;
const isGameLabel = (label: string): label is GameLabel =>
  (GAME_FIELD_TEXT as ReadonlyMap<string, unknown>).has(label);

/** The typed text keys of a game field, or null for a label this release has no text for. */
export function gameFieldText(field: DigitsField) {
  return isGameLabel(field.label) ? (GAME_FIELD_TEXT.get(field.label) ?? null) : null;
}

/** Null: a form this page cannot show, so the product is "unavailable" here. */
export function recipientFormOf(
  product: Pick<CatalogProductDetail, 'deliveryType' | 'inputSchema'>,
): RecipientFormSpec | null {
  const [first] = product.inputSchema;
  if (first === undefined) return null;
  if (first.type === 'tgUsername') {
    return product.inputSchema.length === 1 ? { kind: 'telegram', field: first } : null;
  }
  // A digits field nobody can name must not ask for money: an unlabelled box gets a wrong id.
  const fields = product.inputSchema.filter(
    (field): field is DigitsField => field.type === 'digits' && gameFieldText(field) !== null,
  );
  return product.deliveryType === 'GAME_ID' && fields.length === product.inputSchema.length
    ? { kind: 'game', fields }
    : null;
}
