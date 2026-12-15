import {
  ProductInputSchema,
  RecipientSchema,
  normalizeRecipientInput,
  recipientFieldsOf,
} from '@repo/shared';

/**
 * Why a stored game recipient does not fit the product's form as it is NOW, or null when it does:
 * a readable name, every value the form asks for, no other key, and each value exactly what the form
 * check would store today. Nothing is repaired: the worker sends the STORED text to the supplier, so
 * a value that is only valid after trimming is refused. A missing zone would send the top-up to
 * another player or to nobody.
 *
 * One rule for POST /quotes (a token may outlive a form change) and for the purchase gate. The
 * answer is for a log line: it names keys, never a value.
 */
export function gameRecipientGap(inputSchema: unknown, stored: unknown): string | null {
  const form = ProductInputSchema.safeParse(inputSchema);
  if (!form.success || form.data.length === 0) return 'readable form';
  const recipient = RecipientSchema.safeParse(stored);
  if (!recipient.success) return 'readable recipient';
  const fields = recipientFieldsOf(recipient.data);
  const checked = normalizeRecipientInput(form.data, fields);
  const bad = checked.ok
    ? Object.keys(fields)
        .filter((key) => fields[key] !== checked.input[key])
        .map((key) => `input.${key}`)
    : checked.issues.map(({ path }) => path);
  return bad.length === 0 ? null : `valid ${bad.join(', ')}`;
}
