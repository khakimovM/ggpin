// Product.inputSchema: the recipient form a product needs (docs/04 "Katalog"). A new kind of field
// is a new member of the union and touches no existing row, because the discriminator is `type`.
import { z } from 'zod';

/** `area.name` style i18n key (`fields.tgUsername`); the text lives in packages/i18n. */
const I18N_KEY_PATTERN = /^[a-z][A-Za-z0-9]*(\.[A-Za-z][A-Za-z0-9]*)+$/;
/** The key of one form field: in `inputSchema`, the request's `input` and a recipient's `fields`. */
export const INPUT_KEY_PATTERN = /^[a-z][A-Za-z0-9]{0,31}$/;

export const MAX_INPUT_FIELDS = 8;

/** The most digits a `digits` field may ask for: far above any game's player id. */
export const MAX_DIGITS_LENGTH = 32;

/**
 * Keys a stored recipient uses for what WE add to the typed fields. The stored shape is flat
 * (`{ playerId, zone, displayName }`), so a form field may not take one of these names: its value
 * and ours would overwrite each other. `providerRef` is stored in its own column and is here so
 * that an internal handle can never pass for a form field.
 */
export const RECIPIENT_SERVICE_KEYS: ReadonlySet<string> = new Set([
  'displayName',
  'photoUrl',
  'providerRef',
]);

const fieldShape = {
  key: z
    .string()
    .regex(INPUT_KEY_PATTERN)
    .refine((key) => !RECIPIENT_SERVICE_KEYS.has(key), { message: 'a reserved recipient key' }),
  label: z.string().max(64).regex(I18N_KEY_PATTERN),
};
const DigitCountSchema = z.number().int().min(1).max(MAX_DIGITS_LENGTH);

export const InputFieldSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...fieldShape, type: z.literal('tgUsername') }),
  // A player id or a zone: `min`..`max` is the number of DIGITS, not a range of values. The value
  // is always text: leading zeros count and an id may be longer than a safe integer.
  z
    .strictObject({
      ...fieldShape,
      type: z.literal('digits'),
      min: DigitCountSchema,
      max: DigitCountSchema,
    })
    .refine(({ min, max }) => min <= max, { message: 'min must not exceed max', path: ['min'] }),
]);
export type InputField = z.infer<typeof InputFieldSchema>;

export const ProductInputSchema = z
  .array(InputFieldSchema)
  .max(MAX_INPUT_FIELDS)
  .refine((fields) => new Set(fields.map((field) => field.key)).size === fields.length, {
    message: 'input field keys must be unique',
  })
  // A stored `username` always means a Telegram username (quote-schemas.ts RecipientSchema).
  .refine(
    (fields) => fields.every(({ key, type }) => key !== 'username' || type === 'tgUsername'),
    {
      message: 'the key "username" belongs to a tgUsername field',
    },
  );
export type ProductInput = z.infer<typeof ProductInputSchema>;
