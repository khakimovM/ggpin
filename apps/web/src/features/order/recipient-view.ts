import type { OrderRecipient } from '@repo/shared';

export type RecipientView =
  | { kind: 'telegram'; username: string; name: string }
  /** A game account, or a recipient this release has no words for (`id` null: only its name). */
  | { kind: 'account'; name: string; id: string | null; zone: string | null };

/**
 * Who an order is for, read by key name: the stored keys come back in any order, and a key added
 * later must not break an old page.
 */
export function recipientView({ displayName, fields }: OrderRecipient): RecipientView {
  const username = fields['username'];
  if (username !== undefined) return { kind: 'telegram', username, name: displayName };
  const id = fields['playerId'] ?? null;
  return { kind: 'account', name: displayName, id, zone: fields['zone'] ?? null };
}
