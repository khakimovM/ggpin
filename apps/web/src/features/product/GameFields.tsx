'use client';

import { Button } from '@repo/ui';
import { UserX } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useId, type ClipboardEvent } from 'react';
import { RecipientFieldAlert } from './RecipientFieldAlert';
import { fieldProblem, splitAccount, splitTypedAccount } from './game-account';
import { RecipientInput } from './input-fields';
import { gameFieldText, type DigitsField } from './recipient-form-spec';
import type { RecipientControls } from './use-validate-recipient';

export interface GameFieldsProps {
  fields: readonly DigitsField[];
  controls: RecipientControls;
  /** The server takes no check yet (a 429 and its Retry-After). */
  waiting: boolean;
}

/**
 * The account fields of a game (Product.dc.html `isGameId`, `isGameId2`): one id beside its button,
 * or an id and a zone side by side over a full-width one. What is typed is never cleaned up: a
 * value that is not plain digits is named as an error at once and cannot be sent.
 */
export function GameFields({ fields, controls, waiting }: GameFieldsProps) {
  const t = useTranslations('store.product.recipient');
  const names = useTranslations('fields');
  const alertId = useId();
  const { state, setValue, check } = controls;
  const { phase, values } = state;
  const checking = phase === 'checking';
  const typed = (field: DigitsField) => values[field.key] ?? '';
  const name = (field: DigitsField) => {
    const text = gameFieldText(field);
    return text === null ? field.key : names(text.label);
  };

  // A wrong length is said after "Tekshirish" (the visitor is still typing); a character that is
  // not a digit at once, since typing on cannot make it right.
  const problems = fields.flatMap((field) => {
    const problem = fieldProblem(field, typed(field));
    const shown = phase === 'invalid' || (problem === 'notDigits' && typed(field) !== '');
    return problem !== null && shown ? [{ field, problem }] : [];
  });
  const lines = problems.map(({ field, problem }) => {
    if (problem === 'notDigits') return t('game.digitsOnly', { field: name(field) });
    return field.min === field.max
      ? t('game.lengthExact', { field: name(field), count: field.min })
      : t('game.length', { field: name(field), min: field.min, max: field.max });
  });
  // The server's own answers are about the account as a whole.
  const refused = phase === 'notfound' || (phase === 'invalid' && problems.length === 0);
  if (refused) lines.push(phase === 'notfound' ? t('game.notFound') : t('game.invalid'));

  const [first, second] = fields;
  const pair = first !== undefined && second !== undefined && fields.length === 2;
  const fill = (account: readonly [string, string]) => {
    if (!pair) return;
    setValue(first.key, account[0]);
    setValue(second.key, account[1]);
  };
  const onValueChange = (field: DigitsField, raw: string) => {
    const account = pair ? splitTypedAccount(typed(field), raw) : null;
    if (account === null) setValue(field.key, raw);
    else fill(account);
  };
  // A pasted account replaces both values, whatever either field held before.
  const onPaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const account = pair ? splitAccount(event.clipboardData.getData('text')) : null;
    if (account === null) return;
    event.preventDefault();
    fill(account);
  };

  const inputs = fields.map((field) => {
    const invalid = refused || problems.some((problem) => problem.field.key === field.key);
    return (
      <RecipientInput
        key={field.key}
        field={field}
        value={typed(field)}
        onValueChange={(raw) => onValueChange(field, raw)}
        onSubmit={check}
        onPaste={onPaste}
        disabled={checking}
        invalid={invalid}
        describedBy={invalid ? alertId : undefined}
      />
    );
  });
  const single = fields.length === 1;
  const button = (
    <Button
      onClick={check}
      disabled={first === undefined || typed(first) === '' || checking || waiting}
      loading={checking}
      className={single ? 'mt-6 h-12 self-start' : 'h-12 w-full'}
    >
      {t('check')}
    </Button>
  );

  return (
    <>
      {single ? (
        <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-2">
          {inputs}
          {button}
        </div>
      ) : (
        <>
          <div className="grid grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)] gap-2">{inputs}</div>
          {pair && second.label === 'fields.zone' ? (
            <span className="text-[13px] leading-[18px] font-medium text-foreground-muted tabular-nums">
              {t('game.format')}
            </span>
          ) : null}
          {button}
        </>
      )}
      {lines.length > 0 ? (
        <RecipientFieldAlert
          id={alertId}
          lines={lines}
          icon={phase === 'notfound' ? UserX : undefined}
        />
      ) : null}
    </>
  );
}
