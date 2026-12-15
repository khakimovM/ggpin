'use client';

import type { InputField } from '@repo/shared';
import { Button } from '@repo/ui';
import { useTranslations } from 'next-intl';
import { RecipientInput } from './input-fields';
import { sameRecipient } from './recipient-machine';
import type { RecipientControls } from './use-validate-recipient';

export interface UsernameFieldProps {
  field: InputField;
  controls: RecipientControls;
  /** The visitor's own username, for the "O‘zim" shortcut. */
  ownUsername: string | null;
  /** The server takes no check yet (a 429 and its Retry-After). */
  waiting: boolean;
}

/** The Telegram username with its button, and the "O‘zim" shortcut (Product.dc.html `isUsername`). */
export function UsernameField({ field, controls, ownUsername, waiting }: UsernameFieldProps) {
  const t = useTranslations('store.product');
  const { state, setValue, check } = controls;
  const { phase, values } = state;
  const typed = values[field.key] ?? '';
  const checking = phase === 'checking';
  const fieldError =
    phase === 'invalid'
      ? t('recipient.invalid')
      : phase === 'notfound'
        ? t('recipient.notFound')
        : undefined;
  return (
    <>
      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
        <RecipientInput
          field={field}
          value={typed}
          onValueChange={(raw) => setValue(field.key, raw)}
          onSubmit={check}
          error={fieldError}
          disabled={checking}
        />
        <Button
          onClick={check}
          disabled={typed === '' || checking || waiting}
          loading={checking}
          className="mt-6 h-12 self-start"
        >
          {t('recipient.check')}
        </Button>
      </div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] leading-[18px] font-medium text-foreground-muted">
          {t('recipient.hint')}
        </span>
        {ownUsername !== null && !sameRecipient([field], { [field.key]: ownUsername }, values) ? (
          <Button variant="link" size="sm" onClick={() => setValue(field.key, ownUsername)}>
            {t('recipient.self')}
          </Button>
        ) : null}
      </div>
    </>
  );
}
