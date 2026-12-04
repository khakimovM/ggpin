import { AdminRoleSchema, type Locale } from '@repo/shared';
import { translate } from './translate';

/**
 * An admin role in words for a bot text (9B-M3, Q8): "Ega / Operator / Yordamchi",
 * "Владелец / Оператор / Поддержка". The admin panel keeps the enum (its design shows it).
 * A value that is not a known role is returned as it is, never hidden.
 *
 * NOT HTML-escaped: the result is meant to be a `translate()` parameter, which escapes it once.
 */
export function adminRoleText(locale: Locale, role: string): string {
  const known = AdminRoleSchema.safeParse(role);
  return known.success ? translate(locale, `alerts.adminRole.${known.data}`) : role;
}
