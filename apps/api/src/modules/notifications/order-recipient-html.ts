import { TG_USERNAME_PATTERN, storedRecipientView, type Locale } from '@repo/shared';
import { translate } from '../../common/i18n/translate';

const KEYS = 'bot.order.recipient';

/**
 * The recipient of an order message as finished HTML, or null for a row that stores nothing to
 * show. Read leniently (storedRecipientView); the tags come from the catalog and `translate`
 * escapes every value, so nothing stored can close one.
 *
 * - Telegram: `<code>name</code> (@username)`, or `@username` when the name is the username. The
 *   @username is plain text only when it matches the Telegram pattern; another one is `<code>` too.
 * - Game (D-107): the player's name with the id and, when the form has one, the zone. The customer
 *   checks these against the game, and two players may share a name. Only the id when the supplier
 *   gave no name of its own (the name IS the id).
 * - Anything else: the name.
 */
export function orderRecipientHtml(stored: unknown, locale: Locale): string | null {
  const view = storedRecipientView(stored);
  if (view === null) return null;
  const name = view.displayName;
  const { username, playerId: id, zone } = view.fields;
  if (username !== undefined) return telegramHtml(name, username, locale);
  if (id === undefined) return translate(locale, `${KEYS}.name`, { name });
  const named = name !== id;
  if (zone === undefined) {
    return named
      ? translate(locale, `${KEYS}.nameAndGameId`, { name, id })
      : translate(locale, `${KEYS}.gameId`, { id });
  }
  return named
    ? translate(locale, `${KEYS}.nameAndGameIdZone`, { name, id, zone })
    : translate(locale, `${KEYS}.gameIdZone`, { id, zone });
}

function telegramHtml(name: string, username: string, locale: Locale): string {
  const plain = TG_USERNAME_PATTERN.test(username);
  if (name === username) {
    return translate(locale, plain ? `${KEYS}.username` : `${KEYS}.oddUsername`, { username });
  }
  const both = plain ? `${KEYS}.nameAndUsername` : `${KEYS}.nameAndOddUsername`;
  return translate(locale, both, { name, username });
}
