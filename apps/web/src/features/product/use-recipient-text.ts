'use client';

import { useTranslations } from 'next-intl';
import { accountText } from './game-account';
import { gameFieldText, type RecipientFormSpec } from './recipient-form-spec';
import type { RecipientValues } from './recipient-machine';

export interface RecipientText {
  /** The summary row's name: "Kimga", or the game's own "User ID". */
  label: string;
  /** The summary row's value: "@aziz_k" or "12345678 (1234)"; null without checked values. */
  value: string | null;
  /** The line under the name on the cards: "@aziz_k" or "ID 12345678 (1234)". */
  handle: string | null;
}

/** How the recipient is written on the cards, in the summary and at checkout. */
export function useRecipientText(
  form: RecipientFormSpec,
  canonical: RecipientValues | null,
): RecipientText {
  const t = useTranslations('store.product.recipient');
  const fieldText = useTranslations('fields');
  if (form.kind === 'telegram') {
    const username = canonical?.[form.field.key];
    const value = username === undefined ? null : `@${username}`;
    return { label: t('summary'), value, handle: value };
  }
  const [first] = form.fields;
  const text = first === undefined ? null : gameFieldText(first);
  const label = text === null ? t('summary') : fieldText(text.label);
  if (canonical === null) return { label, value: null, handle: null };
  const value = accountText(form.fields.map(({ key }) => canonical[key] ?? ''));
  return { label, value, handle: t('game.id', { id: value }) };
}
