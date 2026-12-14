import { BANNER_THEME_CLASSES, Icon, SegmentedControl, cn } from '@repo/ui';
import { ArrowRight } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslations } from 'use-intl';
import { BannerGlyph } from './BannerGlyph';
import type { BannerDraft } from './banner-draft';

type Lang = 'uz' | 'ru';

/**
 * The banner as the store's catalog strip draws it (Store.dc.html, web PromoCarousel: the same
 * token classes from @repo/ui), in Uzbek or Russian. The button is drawn, not a link: the preview
 * leads nowhere. An empty title shows a placeholder so the colour and layout are visible at once.
 */
export function BannerPreview({ draft }: { draft: BannerDraft }) {
  const t = useTranslations();
  const headingId = useId();
  const [lang, setLang] = useState<Lang>('uz');
  const look = BANNER_THEME_CLASSES[draft.theme];
  const pick = (uz: string, ru: string) => (lang === 'uz' ? uz : ru).trim();
  const title = pick(draft.titleUz, draft.titleRu);
  const text = pick(draft.textUz, draft.textRu);
  const buttonText = pick(draft.buttonTextUz, draft.buttonTextRu);
  const hasGlyph = draft.image !== null || draft.icon !== null;
  return (
    <section aria-labelledby={headingId} className="flex min-w-0 flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id={headingId} className="m-0 text-xs leading-4 font-extrabold">
          {t('admin.banner.preview.title')}
        </h3>
        <SegmentedControl
          size="sm"
          variant="neutral"
          ariaLabel={t('admin.banner.preview.lang')}
          value={lang}
          onValueChange={setLang}
          options={[
            { value: 'uz', label: t('admin.banner.preview.uz') },
            { value: 'ru', label: t('admin.banner.preview.ru') },
          ]}
        />
      </div>
      <div
        lang={lang}
        className={cn(
          'relative flex min-h-[176px] flex-col justify-center gap-2 overflow-hidden rounded-[24px] px-5 py-6 sm:pr-[172px]',
          look.surface,
        )}
      >
        <span className="relative z-10 font-display text-[19px] leading-[1.2] font-bold tracking-[-.03em] text-balance break-words">
          {title === '' ? t('admin.banner.preview.titlePlaceholder') : title}
        </span>
        {text === '' ? null : (
          <span className="relative z-10 text-[13px] leading-[19px] font-semibold break-words">
            {text}
          </span>
        )}
        {buttonText === '' ? null : (
          <span
            className={cn(
              'relative z-10 mt-1 flex h-9 items-center gap-1.5 self-start rounded-xl px-3.5 text-[13px] font-extrabold',
              look.button,
            )}
          >
            {buttonText}
            <Icon icon={ArrowRight} size={14} />
          </span>
        )}
        {hasGlyph ? (
          <span
            aria-hidden="true"
            className={cn(
              'absolute top-1/2 right-7 hidden size-[124px] -translate-y-1/2 -rotate-[10deg] place-items-center overflow-hidden rounded-full sm:grid',
              look.glyphSurface,
            )}
          >
            <BannerGlyph imageSrc={draft.image?.src ?? null} icon={draft.icon} size={50} />
          </span>
        ) : null}
      </div>
      {draft.image !== null && draft.image.src === null ? (
        <p className="m-0 text-[11px] leading-[15px] font-semibold text-foreground-muted">
          {t('admin.banner.preview.imageHidden')}
        </p>
      ) : null}
    </section>
  );
}
