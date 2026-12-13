import { BROADCAST_BUTTON_TEXT_MAX_LENGTH, BROADCAST_BUTTON_URL_MAX_LENGTH } from '@repo/shared';
import { useTranslations } from 'use-intl';
import { FormField } from '../catalog/FormField';
import type { ButtonIssue } from './broadcast-draft';

type ButtonField = 'buttonTextUz' | 'buttonTextRu' | 'buttonUrl';

interface Props {
  values: Record<ButtonField, string>;
  issues: Record<ButtonField, ButtonIssue | null>;
  /** Show «fill all three» and «https only» only after a field was left or a save was tried. */
  showIncomplete: boolean;
  onChange: (field: ButtonField, value: string) => void;
  /** Leaving the URL field (the form writes the URL in its canonical form then). */
  onUrlBlur: () => void;
  onBlur: () => void;
}

/** The optional link button: all three fields or none, the link https only (D-72 (11)). */
export function BroadcastButtonFields({
  values,
  issues,
  showIncomplete,
  onChange,
  onUrlBlur,
  onBlur,
}: Props) {
  const t = useTranslations();
  const error = (field: ButtonField) => {
    const issue = issues[field];
    const waits = issue === 'incomplete' || issue === 'httpsOnly';
    if (issue === null || (waits && !showIncomplete)) return null;
    if (issue === 'tooLong') {
      return t('admin.broadcast.form.button.textTooLong', {
        max: BROADCAST_BUTTON_TEXT_MAX_LENGTH,
      });
    }
    if (issue === 'invalid') return t('admin.broadcast.form.button.textInvalid');
    if (issue === 'httpsOnly') return t('admin.broadcast.form.button.httpsOnly');
    return t('admin.broadcast.form.button.incomplete');
  };
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
      <legend className="mb-2.5 p-0 text-xs leading-4 font-extrabold">
        {t('admin.broadcast.form.button.title')}
      </legend>
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        <FormField
          label={t('admin.broadcast.form.button.textUz')}
          value={values.buttonTextUz}
          onChange={(value) => onChange('buttonTextUz', value)}
          onBlur={onBlur}
          error={error('buttonTextUz')}
          maxLength={BROADCAST_BUTTON_TEXT_MAX_LENGTH + 16}
        />
        <FormField
          label={t('admin.broadcast.form.button.textRu')}
          value={values.buttonTextRu}
          onChange={(value) => onChange('buttonTextRu', value)}
          onBlur={onBlur}
          error={error('buttonTextRu')}
          maxLength={BROADCAST_BUTTON_TEXT_MAX_LENGTH + 16}
        />
      </div>
      <FormField
        label={t('admin.broadcast.form.button.url')}
        value={values.buttonUrl}
        onChange={(value) => onChange('buttonUrl', value)}
        onBlur={() => {
          onUrlBlur();
          onBlur();
        }}
        hint={t('admin.broadcast.form.button.urlHint')}
        error={error('buttonUrl')}
        code
        maxLength={BROADCAST_BUTTON_URL_MAX_LENGTH}
      />
    </fieldset>
  );
}
