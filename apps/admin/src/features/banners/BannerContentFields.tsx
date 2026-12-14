import {
  BANNER_BUTTON_TEXT_MAX_LENGTH,
  BANNER_HREF_MAX_LENGTH,
  BANNER_TEXT_MAX_LENGTH,
  BANNER_TITLE_MAX_LENGTH,
  BRAND,
} from '@repo/shared';
import { useTranslations } from 'use-intl';
import { FormField } from '../catalog/FormField';
import {
  WAITING_ISSUES,
  type BannerDraft,
  type ButtonIssue,
  type DraftIssues,
  type TextIssue,
} from './banner-draft';

type TextField = 'titleUz' | 'titleRu' | 'textUz' | 'textRu';
type ButtonField = 'buttonTextUz' | 'buttonTextRu' | 'buttonHref';
type Field = TextField | ButtonField;

interface Props {
  draft: BannerDraft;
  issues: DraftIssues;
  /** Show «required» and «fill the pair» only after a field was left or a save was tried. */
  showWaiting: boolean;
  onChange: (field: Field, value: string) => void;
  /** Leaving the link field (the editor writes an https link in its canonical form then). */
  onHrefBlur: () => void;
  onBlur: () => void;
}

/** Titles and texts in both languages, and the optional button: all three fields or none. */
export function BannerContentFields({
  draft,
  issues,
  showWaiting,
  onChange,
  onHrefBlur,
  onBlur,
}: Props) {
  const t = useTranslations();
  const textError = (issue: TextIssue | null, max: number) => {
    if (issue === null || (WAITING_ISSUES.has(issue) && !showWaiting)) return null;
    return t(`admin.banner.form.issue.${issue}`, { max });
  };
  const buttonError = (issue: ButtonIssue | null) => {
    if (issue === null || (WAITING_ISSUES.has(issue) && !showWaiting)) return null;
    if (issue === 'href') {
      return t('admin.banner.form.button.hrefInvalid', { domain: BRAND.domain });
    }
    if (issue === 'incomplete') return t('admin.banner.form.button.incomplete');
    return t(`admin.banner.form.issue.${issue}`, { max: BANNER_BUTTON_TEXT_MAX_LENGTH });
  };
  const text = (field: TextField, max: number, hint?: string) => (
    <FormField
      label={t(`admin.banner.form.${field}`)}
      value={draft[field]}
      onChange={(value) => onChange(field, value)}
      onBlur={onBlur}
      hint={hint}
      error={textError(issues[field], max)}
      maxLength={max + 16}
    />
  );
  const button = (field: Exclude<ButtonField, 'buttonHref'>) => (
    <FormField
      label={t(`admin.banner.form.button.${field}`)}
      value={draft[field]}
      onChange={(value) => onChange(field, value)}
      onBlur={onBlur}
      error={buttonError(issues[field])}
      maxLength={BANNER_BUTTON_TEXT_MAX_LENGTH + 16}
    />
  );
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {text('titleUz', BANNER_TITLE_MAX_LENGTH)}
        {text('titleRu', BANNER_TITLE_MAX_LENGTH)}
        {text('textUz', BANNER_TEXT_MAX_LENGTH, t('admin.banner.form.textHint'))}
        {text('textRu', BANNER_TEXT_MAX_LENGTH, t('admin.banner.form.textHint'))}
      </div>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
        <legend className="mb-2 p-0 text-xs leading-4 font-extrabold">
          {t('admin.banner.form.button.title')}
        </legend>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {button('buttonTextUz')}
          {button('buttonTextRu')}
        </div>
        <FormField
          label={t('admin.banner.form.button.buttonHref')}
          value={draft.buttonHref}
          onChange={(value) => onChange('buttonHref', value)}
          onBlur={() => {
            onHrefBlur();
            onBlur();
          }}
          hint={t('admin.banner.form.button.hrefHint', { domain: BRAND.domain })}
          error={buttonError(issues.buttonHref)}
          code
          maxLength={BANNER_HREF_MAX_LENGTH}
        />
      </fieldset>
    </div>
  );
}
