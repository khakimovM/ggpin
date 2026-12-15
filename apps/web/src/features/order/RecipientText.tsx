'use client';

import { useTranslations } from 'next-intl';
import type { RecipientView } from './recipient-view';

export interface RecipientTextProps {
  to: RecipientView;
  /** Put the display name after a Telegram username too ("@aziz_k · Aziz"). */
  withName?: boolean;
}

/**
 * "@aziz_k", "SardorPRO · ID 5123456789" or "SardorPRO · ID 84512376 (2051)", inside the caller's
 * line of text. A player's nickname is cut when it is too long; the id never is, it moves to the
 * next line instead (so the caller must not truncate an `account` line). All of it is user data,
 * rendered as text only.
 */
export function RecipientText({ to, withName = false }: RecipientTextProps) {
  const t = useTranslations('store.order.recipient');
  if (to.kind === 'telegram') return `@${to.username}${withName ? ` · ${to.name}` : ''}`;

  const { name, id, zone } = to;
  const account =
    id === null ? null : zone === null ? t('id', { id }) : t('idWithZone', { id, zone });
  // A player without a nickname is stored under the id: do not say it twice.
  if (account !== null && name === id) return <AccountId text={account} />;
  return (
    <>
      {/* 1em less than the line, so the dot stays beside the name when the id wraps. */}
      <span className="inline-block max-w-[calc(100%-1em)] truncate align-bottom">{name}</span>
      {account === null ? null : (
        <>
          {' · '}
          <AccountId text={account} />
        </>
      )}
    </>
  );
}

function AccountId({ text }: { text: string }) {
  return <span className="inline-block max-w-full align-bottom wrap-anywhere">{text}</span>;
}
