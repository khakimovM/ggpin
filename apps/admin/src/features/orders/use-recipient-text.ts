import type { AdminOrderRow } from '@repo/shared';
import { useTranslations } from 'use-intl';

/**
 * The recipient in one line: the resolved name and, for a game order, the player's id and zone
 * (D-107 (4)). Names repeat in a game, so the operator compares the id. A Telegram order shows its
 * name only, as before.
 */
export function useRecipientText(): (recipient: AdminOrderRow['recipient']) => string {
  const t = useTranslations();
  return ({ displayName, fields }) => {
    const name = displayName ?? '—';
    const { playerId: id, zone } = fields;
    if (id === undefined) return name;
    return zone === undefined
      ? t('admin.orders.recipient.gameId', { name, id })
      : t('admin.orders.recipient.gameIdZone', { name, id, zone });
  };
}
