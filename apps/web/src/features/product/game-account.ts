import { canonicalInput } from './recipient-machine';
import type { DigitsField } from './recipient-form-spec';

// A wrong player id is money sent to a stranger, so nothing here repairs what was typed: a value
// is either split by the one unambiguous pattern the game itself shows, or left alone and refused.

/** "12345678 (1234)", as Mobile Legends shows and copies an account; "ID:" may stand before it. */
const ACCOUNT = /^\s*(?:ID\s*:?\s*)?([0-9]{1,32})\s*\(\s*([0-9]{1,32})\s*\)\s*$/i;
const MAX_ACCOUNT_LENGTH = 100;

/** The id and the zone of an account text, or null when it is anything else. */
export function splitAccount(text: string): readonly [string, string] | null {
  if (text.length > MAX_ACCOUNT_LENGTH) return null;
  const [, id, zone] = ACCOUNT.exec(text) ?? [];
  return id !== undefined && zone !== undefined ? [id, zone] : null;
}

/**
 * The same for a field's change event: autofill and the keyboard's clipboard bar insert text with
 * no paste event. Only into an empty field, or typed one character at a time: text dropped into a
 * half-filled field runs into what is there ("99" + "12345678 (1234)") and would split wrongly.
 */
export function splitTypedAccount(
  previous: string,
  next: string,
): readonly [string, string] | null {
  const typed = next.length === previous.length + 1 && next.startsWith(previous);
  return previous === '' || typed ? splitAccount(next) : null;
}

export type FieldProblem = 'notDigits' | 'length';

/** What is wrong with one typed value; whether anything is, is the shared rule's decision. */
export function fieldProblem(field: DigitsField, raw: string): FieldProblem | null {
  if (canonicalInput([field], { [field.key]: raw }) !== null) return null;
  return /[^0-9]/.test(raw.trim()) ? 'notDigits' : 'length';
}

/** "12345678 (1234)": the values in the form's field order, always as text. */
export function accountText(values: readonly string[]): string {
  return values.map((value, index) => (index === 0 ? value : `(${value})`)).join(' ');
}
