import { BANNER_ICONS, BANNER_THEMES, type BannerIcon, type BannerTheme } from '@repo/shared';
import { BANNER_THEME_CLASSES, cn } from '@repo/ui';
import { useId, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { BannerGlyph } from './BannerGlyph';

const NO_ICON = 'none';
type IconChoice = BannerIcon | typeof NO_ICON;
const ICON_CHOICES: readonly IconChoice[] = [...BANNER_ICONS, NO_ICON];

const OPTION =
  'flex min-h-11 cursor-pointer items-center gap-2 rounded-[9px] border-[1.5px] px-2.5 py-1.5 text-xs leading-4 font-bold has-[:checked]:border-primary has-[:checked]:bg-primary-soft has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-primary-soft';

function Choice({
  name,
  checked,
  onSelect,
  label,
  children,
}: {
  name: string;
  checked: boolean;
  onSelect: () => void;
  label: string;
  children: ReactNode;
}) {
  return (
    <label className={cn(OPTION, checked ? 'text-foreground' : 'border-input-border')}>
      <input type="radio" name={name} checked={checked} onChange={onSelect} className="sr-only" />
      {children}
      <span>{label}</span>
    </label>
  );
}

interface Props {
  theme: BannerTheme;
  icon: BannerIcon | null;
  /** With a picture the glyph is not drawn: say so under the glyph choice. */
  hasImage: boolean;
  onTheme: (theme: BannerTheme) => void;
  onIcon: (icon: BannerIcon | null) => void;
}

/**
 * The banner's colour (a swatch per design-token pair, never free CSS) and its glyph, both from
 * the fixed shared lists (docs/04 «Bannerlar»). Native radios: arrow keys move inside a group.
 */
export function BannerLookFields({ theme, icon, hasImage, onTheme, onIcon }: Props) {
  const t = useTranslations();
  const name = useId();
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-xs leading-4 font-extrabold">
          {t('admin.banner.form.theme')}
        </legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {BANNER_THEMES.map((value) => (
            <Choice
              key={value}
              name={`${name}-theme`}
              checked={theme === value}
              onSelect={() => onTheme(value)}
              label={t(`admin.banner.theme.${value}`)}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'size-6 flex-none rounded-full border border-border',
                  BANNER_THEME_CLASSES[value].surface,
                )}
              />
            </Choice>
          ))}
        </div>
      </fieldset>
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-2 p-0 text-xs leading-4 font-extrabold">
          {t('admin.banner.form.icon')}
        </legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {ICON_CHOICES.map((value) => (
            <Choice
              key={value}
              name={`${name}-icon`}
              checked={(icon ?? NO_ICON) === value}
              onSelect={() => onIcon(value === NO_ICON ? null : value)}
              label={t(`admin.banner.icon.${value}`)}
            >
              <span
                aria-hidden="true"
                className="grid size-6 flex-none place-items-center rounded-full bg-muted text-foreground"
              >
                {value === NO_ICON ? null : <BannerGlyph imageSrc={null} icon={value} size={14} />}
              </span>
            </Choice>
          ))}
        </div>
        {hasImage ? (
          <span className="text-[11px] leading-[15px] font-semibold text-foreground-muted">
            {t('admin.banner.form.iconWithImage')}
          </span>
        ) : null}
      </fieldset>
    </div>
  );
}
