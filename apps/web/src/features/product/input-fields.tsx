'use client';

import type { InputField } from '@repo/shared';
import { Input } from '@repo/ui';
import { useTranslations } from 'next-intl';
import type { ClipboardEvent, KeyboardEvent, ReactNode } from 'react';
import { gameFieldText } from './recipient-form-spec';

export interface RecipientInputProps {
  field: InputField;
  value: string;
  onValueChange: (value: string) => void;
  /** Pressing Enter in the field. */
  onSubmit: () => void;
  error?: ReactNode;
  disabled?: boolean;
  /** `digits` only: several fields share one message, so a field is marked and points to it. */
  invalid?: boolean;
  describedBy?: string;
  onPaste?: (event: ClipboardEvent<HTMLInputElement>) => void;
}

/**
 * One field of the product's `inputSchema`, picked by its `type`. A form this page cannot show
 * never reaches this component (`recipientFormOf`; the product is "unavailable" instead). The
 * label is the catalog's `fields.*` key, mapped per type so the key stays a typed one.
 */
export function RecipientInput({
  field,
  value,
  onValueChange,
  onSubmit,
  error,
  disabled,
  invalid = false,
  describedBy,
  onPaste,
}: RecipientInputProps) {
  const t = useTranslations('fields');
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      onSubmit();
    }
  };
  switch (field.type) {
    case 'tgUsername':
      return (
        <Input
          kind="username"
          label={t('tgUsername')}
          value={value}
          onValueChange={onValueChange}
          onKeyDown={onKeyDown}
          error={error}
          disabled={disabled}
          maxLength={33}
          placeholder={t('tgUsernamePlaceholder')}
        />
      );
    case 'digits': {
      const text = gameFieldText(field);
      // Not the Input's own `digits` kind: it drops every other character, and "12345678 (1234)"
      // would become one wrong id. For the same reason no `maxLength`: it cuts a pasted id short.
      return (
        <Input
          label={text === null ? field.key : t(text.label)}
          value={value}
          onValueChange={onValueChange}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          disabled={disabled}
          inputMode="numeric"
          autoComplete="off"
          spellCheck={false}
          placeholder={text === null ? undefined : t(text.placeholder)}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          className={`w-full text-base font-bold tabular-nums ${invalid ? 'border-danger focus:border-danger focus:ring-danger-soft' : ''}`}
        />
      );
    }
  }
}
