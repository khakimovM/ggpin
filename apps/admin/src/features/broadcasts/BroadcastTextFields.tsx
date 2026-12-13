import { broadcastTextLimit } from '@repo/shared';
import { FOCUS_RING, cn } from '@repo/ui';
import { useId, useState, type KeyboardEvent } from 'react';
import { useTranslations } from 'use-intl';
import { textLength, type DraftLang, type TextIssue } from './broadcast-draft';

const LANGS: readonly DraftLang[] = ['uz', 'ru'];
const FIELD = { uz: 'textUz', ru: 'textRu' } as const;

interface Props {
  textUz: string;
  textRu: string;
  hasImage: boolean;
  issues: { textUz: TextIssue | null; textRu: TextIssue | null };
  /** Show «required» too (after a save attempt or once a field was left). */
  showRequired: boolean;
  onChange: (field: 'textUz' | 'textRu', value: string) => void;
  onBlur: () => void;
}

/**
 * The uz / ru texts (AdminOps.dc.html `broadcast`: language tabs over one textarea) with a live
 * counter per language; with a picture the limit is the 1024-character caption (D-106).
 */
export function BroadcastTextFields(props: Props) {
  const t = useTranslations();
  const id = useId();
  const [lang, setLang] = useState<DraftLang>('uz');
  const max = broadcastTextLimit(props.hasImage);
  const field = FIELD[lang];
  const value = props[field];
  const length = textLength(value);
  const raw = props.issues[field];
  const issue = raw === 'required' && !props.showRequired ? null : raw;
  const visible = (one: DraftLang) => {
    const found = props.issues[FIELD[one]];
    return found !== null && (found !== 'required' || props.showRequired);
  };
  const onTabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
    event.preventDefault();
    const next = lang === 'uz' ? 'ru' : 'uz';
    setLang(next);
    document.getElementById(`${id}-tab-${next}`)?.focus();
  };
  const message =
    issue === null
      ? null
      : t(`admin.broadcast.form.${issue}`, {
          max: issue === 'tooLong' ? broadcastTextLimit(false) : max,
        });
  return (
    <div className="flex flex-col gap-2.5">
      <div
        role="tablist"
        aria-label={t('admin.broadcast.form.langLabel')}
        className="-mx-3.5 -mt-1 flex gap-1 border-b border-border px-2.5"
      >
        {LANGS.map((one) => (
          <button
            key={one}
            id={`${id}-tab-${one}`}
            type="button"
            role="tab"
            aria-selected={lang === one}
            aria-controls={`${id}-panel`}
            tabIndex={lang === one ? 0 : -1}
            onClick={() => setLang(one)}
            onKeyDown={onTabKey}
            className={cn(
              'relative inline-flex h-[42px] items-center gap-1.5 rounded-xs px-2.5 text-xs leading-none font-extrabold',
              lang === one
                ? 'text-foreground'
                : 'text-foreground-muted hover:text-foreground-secondary',
              FOCUS_RING,
            )}
          >
            {t(one === 'uz' ? 'admin.broadcast.form.langUz' : 'admin.broadcast.form.langRu')}
            {visible(one) ? (
              <span className="size-1.5 rounded-full bg-danger" aria-hidden="true" />
            ) : null}
            {visible(one) ? (
              <span className="sr-only">{t('admin.broadcast.form.langIssue')}</span>
            ) : null}
            <span
              aria-hidden="true"
              className={cn(
                'absolute right-1.5 -bottom-px left-1.5 h-0.5',
                lang === one ? 'bg-primary' : 'bg-transparent',
              )}
            />
          </button>
        ))}
      </div>
      <div
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-${lang}`}
        className="flex flex-col gap-[5px]"
      >
        <label
          htmlFor={`${id}-text`}
          className="text-[11px] leading-[14px] font-extrabold text-foreground-secondary"
        >
          {t(lang === 'uz' ? 'admin.broadcast.form.textUz' : 'admin.broadcast.form.textRu')}
        </label>
        <textarea
          key={lang}
          id={`${id}-text`}
          value={value}
          rows={6}
          lang={lang}
          aria-invalid={issue !== null}
          aria-describedby={`${id}-count ${id}-note`}
          onChange={(event) => props.onChange(field, event.target.value)}
          onBlur={props.onBlur}
          className={cn(
            'w-full min-w-0 resize-y rounded-[9px] border-[1.5px] bg-input px-2.5 py-2 text-[13px] leading-[19px] font-semibold text-foreground',
            'focus:border-ring focus:ring-[3px] focus:ring-primary-soft focus:outline-none',
            issue === null ? 'border-input-border' : 'border-danger',
          )}
        />
        <div className="flex items-start justify-between gap-3">
          <span
            id={`${id}-note`}
            className={cn(
              'text-[11px] leading-[15px] font-semibold',
              issue === null ? 'text-foreground-muted' : 'text-danger-text',
            )}
          >
            {message ??
              (props.hasImage
                ? t('admin.broadcast.form.captionNote', { max })
                : t('admin.broadcast.form.textHint'))}
          </span>
          <span
            id={`${id}-count`}
            className={cn(
              'flex-none text-[11px] leading-[15px] font-bold tabular-nums',
              length > max ? 'text-danger-text' : 'text-foreground-muted',
            )}
          >
            {t('admin.broadcast.form.counter', { length, max })}
          </span>
        </div>
      </div>
    </div>
  );
}
