import { LOCALES, type BroadcastAudience } from '@repo/shared';
import { Button, cn } from '@repo/ui';
import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { FormField } from '../catalog/FormField';
import { SelectFilter } from '../common/SelectFilter';
import type { AudienceKind, BroadcastDraft } from './broadcast-draft';
import { useAudienceCount } from './broadcast-queries';

const KINDS: readonly AudienceKind[] = ['all', 'locale', 'active', 'buyers'];

type AudienceFields = Pick<BroadcastDraft, 'audienceKind' | 'locale' | 'days'>;

interface Props {
  value: AudienceFields;
  /** The audience the fields name now, or null while the days field is not valid. */
  audience: BroadcastAudience | null;
  daysInvalid: boolean;
  onChange: (patch: Partial<AudienceFields>) => void;
}

/** The live recipient count of the chosen audience (debounced, from the API). */
function RecipientCount({ audience }: { audience: BroadcastAudience | null }) {
  const t = useTranslations();
  const count = useAudienceCount(audience);
  if (audience === null) return null;
  if (count.failed) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2 text-xs leading-4 font-semibold text-danger-text">
        {t('admin.broadcast.audience.countFailed')}
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={count.retrying}
          onClick={count.retry}
        >
          {t('admin.states.retry')}
        </Button>
      </span>
    );
  }
  return (
    <span
      role="status"
      className="text-xs leading-4 font-extrabold text-foreground tabular-nums"
      aria-busy={count.loading}
    >
      {count.count === undefined
        ? t('admin.broadcast.audience.counting')
        : t('admin.broadcast.audience.recipients', { count: count.count })}
    </span>
  );
}

/**
 * Who receives it (AdminOps.dc.html `broadcast` «Auditoriya»: radio cards): everyone, one
 * language, active in the last N days, or buyers; the chosen one's count comes from the API.
 */
export function AudiencePicker({ value, audience, daysInvalid, onChange }: Props) {
  const t = useTranslations();
  const id = useId();
  const hint: Record<AudienceKind, string> = {
    all: t('admin.broadcast.audience.allHint'),
    locale: t('admin.broadcast.audience.localeHint'),
    active: t('admin.broadcast.audience.activeHint'),
    buyers: t('admin.broadcast.audience.buyersHint'),
  };
  const label: Record<AudienceKind, string> = {
    all: t('admin.broadcast.audience.all'),
    locale: t('admin.broadcast.audience.locale'),
    active: t('admin.broadcast.audience.active'),
    buyers: t('admin.broadcast.audience.buyers'),
  };
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2.5 border-0 p-0">
      <legend className="mb-2.5 p-0 text-[13px] leading-[18px] font-extrabold">
        {t('admin.broadcast.audience.title')}
      </legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-2">
        {KINDS.map((kind) => {
          const on = value.audienceKind === kind;
          return (
            <label
              key={kind}
              className={cn(
                'flex cursor-pointer items-start gap-2.5 rounded-[10px] border-[1.5px] px-3 py-2.5',
                'has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-primary-soft',
                on ? 'border-primary bg-primary-soft' : 'border-border bg-card',
              )}
            >
              <input
                type="radio"
                name={`${id}-audience`}
                value={kind}
                checked={on}
                onChange={() => onChange({ audienceKind: kind })}
                className="mt-0.5 size-4 flex-none accent-primary"
              />
              <span className="flex min-w-0 flex-col gap-px">
                <span className="text-xs leading-4 font-extrabold text-foreground">
                  {label[kind]}
                </span>
                <span className="text-[11px] leading-[14px] font-semibold text-foreground-muted">
                  {hint[kind]}
                </span>
              </span>
            </label>
          );
        })}
      </div>
      {value.audienceKind === 'locale' ? (
        <span>
          <SelectFilter
            label={t('admin.broadcast.audience.localeField')}
            value={value.locale}
            onChange={(next) => {
              const locale = LOCALES.find((one) => one === next);
              if (locale !== undefined) onChange({ locale });
            }}
            options={LOCALES.map((locale) => ({
              value: locale,
              label: t(
                locale === 'uz'
                  ? 'admin.broadcast.audience.localeUz'
                  : 'admin.broadcast.audience.localeRu',
              ),
            }))}
          />
        </span>
      ) : null}
      {value.audienceKind === 'active' ? (
        <div className="max-w-[220px]">
          <FormField
            label={t('admin.broadcast.audience.daysField')}
            value={value.days}
            onChange={(days) => onChange({ days })}
            inputMode="numeric"
            code
            maxLength={3}
            hint={t('admin.broadcast.audience.daysHint')}
            error={daysInvalid ? t('admin.broadcast.audience.daysInvalid') : null}
          />
        </div>
      ) : null}
      <RecipientCount audience={audience} />
      <p className="m-0 text-[11px] leading-[15px] font-semibold text-foreground-muted">
        {t('admin.broadcast.audience.excluded')}
      </p>
    </fieldset>
  );
}
