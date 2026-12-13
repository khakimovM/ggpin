import { BRAND } from '@repo/shared';
import { FOCUS_RING, Icon, cn } from '@repo/ui';
import { ImageIcon } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { DraftLang } from './broadcast-draft';

export interface PreviewMessage {
  textUz: string;
  textRu: string;
  button: { textUz: string; textRu: string; url: string } | null;
  /** The picture's source; undefined: no picture; null: a picture that cannot be previewed. */
  imageSrc: string | null | undefined;
}

const LANGS: readonly DraftLang[] = ['uz', 'ru'];

/** One chat button below the bubble (the owner's link, then the bot's opt-out). */
function ChatButton({ label, link }: { label: string; link: boolean }) {
  return (
    <span className="flex h-9 items-center justify-center gap-1 rounded-[10px] bg-card/70 px-3 text-[13px] leading-none font-bold text-foreground">
      <span className="truncate">{label}</span>
      {link ? <span aria-hidden="true">↗</span> : null}
    </span>
  );
}

/**
 * How the bot shows the message (AdminOps.dc.html `broadcast` «Telegram ko‘rinishi»): the picture
 * on top when there is one, the plain text with its line breaks (React text, never HTML), the
 * owner's link button and the opt-out button the bot adds under every broadcast.
 */
export function BroadcastPreview({ message }: { message: PreviewMessage }) {
  const t = useTranslations();
  const id = useId();
  const [lang, setLang] = useState<DraftLang>('uz');
  const text = (lang === 'uz' ? message.textUz : message.textRu).trim();
  const buttonText =
    message.button === null ? '' : lang === 'uz' ? message.button.textUz : message.button.textRu;
  return (
    <section aria-labelledby={`${id}-title`} className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <h2
          id={`${id}-title`}
          className="m-0 text-[10px] leading-[14px] font-extrabold tracking-[.06em] text-foreground-muted uppercase"
        >
          {t('admin.broadcast.preview.title')}
        </h2>
        <div
          role="group"
          aria-label={t('admin.broadcast.preview.langLabel')}
          className="inline-flex gap-0.5 rounded-[8px] bg-muted p-[2px]"
        >
          {LANGS.map((one) => (
            <button
              key={one}
              type="button"
              aria-pressed={lang === one}
              onClick={() => setLang(one)}
              className={cn(
                'h-6 rounded-[6px] px-2 text-[11px] leading-none font-bold',
                lang === one ? 'bg-card text-foreground shadow-sm' : 'text-foreground-secondary',
                FOCUS_RING,
              )}
            >
              {t(one === 'uz' ? 'admin.broadcast.preview.uz' : 'admin.broadcast.preview.ru')}
            </button>
          ))}
        </div>
      </div>
      <div className="rounded-md bg-info-soft px-3 py-4" lang={lang}>
        <div className="max-w-[300px] overflow-hidden rounded-[14px_14px_14px_4px] bg-card text-foreground shadow-sm">
          {message.imageSrc === undefined ? null : message.imageSrc === null ? (
            <div className="grid h-[120px] place-items-center bg-muted text-foreground-muted">
              <Icon icon={ImageIcon} size={22} />
              <span className="sr-only">{t('admin.broadcast.preview.imageMissing')}</span>
            </div>
          ) : (
            <img
              src={message.imageSrc}
              alt={t('admin.broadcast.preview.imageAlt')}
              className="block max-h-[240px] w-full bg-muted object-cover"
            />
          )}
          <div className="flex flex-col gap-1 px-2.5 pt-2 pb-1.5">
            <span className="text-[13px] leading-4 font-extrabold text-primary-soft-foreground">
              {BRAND.name}
            </span>
            {text === '' ? (
              <span className="text-[13px] leading-[18px] font-medium text-foreground-muted italic">
                {t('admin.broadcast.preview.empty')}
              </span>
            ) : (
              <p className="m-0 text-[13px] leading-[18px] font-medium break-words whitespace-pre-wrap">
                {text}
              </p>
            )}
          </div>
        </div>
        <div className="mt-1 flex max-w-[300px] flex-col gap-1">
          {buttonText.trim() === '' ? null : <ChatButton label={buttonText} link />}
          <ChatButton
            label={t(
              lang === 'uz'
                ? 'admin.broadcast.preview.optOutUz'
                : 'admin.broadcast.preview.optOutRu',
            )}
            link={false}
          />
        </div>
      </div>
      <p className="m-0 text-[11px] leading-[15px] font-semibold text-foreground-muted">
        {t('admin.broadcast.preview.note')}
      </p>
    </section>
  );
}
