import { FIELD_FOCUS, cn } from '@repo/ui';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { FilterPills } from '../common/FilterPills';
import {
  MAX_RANGE_DAYS,
  isDay,
  rangeProblem,
  selectionDays,
  tashkentToday,
  type DashboardPeriodId,
  type DashboardSelection,
} from './dashboard-period';

const PRESETS = ['today', 'week', 'month', 'quarter'] as const;

interface Props {
  selection: DashboardSelection;
  /** A preset clears the typed days; a typed day makes the period a range. */
  onChange: (patch: { period: DashboardPeriodId; from: string; to: string }) => void;
  now: Date;
  /** Only these presets (the users screen has no "today": one day draws no growth line). */
  presets?: readonly (typeof PRESETS)[number][];
  /** Without the date inputs (a compact picker inside a panel). */
  presetsOnly?: boolean;
  /** The pill group's name (the users screen names its own: the period of its statistics). */
  label?: string;
}

const DATE_INPUT = cn(
  'h-8 rounded-[8px] border border-border bg-card px-2 text-xs leading-none font-semibold text-foreground tabular-nums scheme-light dark:scheme-dark',
  FIELD_FOCUS,
);

/**
 * The period of the dashboard figures: the presets as pills and, beside them, the first and the
 * last day as native date inputs (a calendar in every browser, no extra dependency). The inputs
 * always show the days of the current period; changing one turns the period into a range.
 */
export function DashboardPeriodPicker({
  selection,
  onChange,
  now,
  presets = PRESETS,
  presetsOnly = false,
  label,
}: Props) {
  const t = useTranslations();
  const days = selectionDays(selection, now);
  const today = tashkentToday(now);
  const problem =
    selection.period === 'range' ? rangeProblem(selection.from, selection.to, now) : null;
  // The inputs keep what is being typed (the URL follows a moment later, and a half-typed day is
  // not sent); only a new period from outside (a pill, Back, the URL catching up) replaces it.
  const shown = `${days.from}|${days.to}`;
  const [draft, setDraft] = useState({ ...days, shown });
  if (draft.shown !== shown) setDraft({ ...days, shown });
  const pick = (next: { from: string; to: string }) => {
    setDraft({ ...next, shown: draft.shown });
    if (isDay(next.from) && isDay(next.to)) onChange({ period: 'range', ...next });
  };
  return (
    <div className="flex flex-col items-end gap-1 max-sm:items-start">
      <div className="flex flex-wrap items-center gap-2">
        <FilterPills
          label={label ?? t('admin.dashboard.period.label')}
          value={selection.period}
          onChange={(value) => {
            const period = presets.find((id) => id === value) ?? 'month';
            // A pill always puts its own days back in the inputs, even the active pill after a
            // cleared input (the URL does not change then, so nothing else would reset them).
            const next = selectionDays({ period, from: '', to: '' }, now);
            setDraft({ ...next, shown: `${next.from}|${next.to}` });
            onChange({ period, from: '', to: '' });
          }}
          options={presets.map((id) => ({ value: id, label: t(`admin.dashboard.period.${id}`) }))}
        />
        {presetsOnly ? null : (
          <fieldset className="m-0 flex items-center gap-1.5 border-0 p-0">
            <legend className="sr-only">{t('admin.dashboard.range.label')}</legend>
            <input
              type="date"
              aria-label={t('admin.dashboard.range.from')}
              value={draft.from}
              max={draft.to || today}
              onChange={(event) => pick({ from: event.target.value, to: draft.to })}
              className={DATE_INPUT}
            />
            <span aria-hidden="true" className="text-xs font-bold text-foreground-muted">
              –
            </span>
            <input
              type="date"
              aria-label={t('admin.dashboard.range.to')}
              value={draft.to}
              min={draft.from || undefined}
              max={today}
              onChange={(event) => pick({ from: draft.from, to: event.target.value })}
              className={DATE_INPUT}
            />
          </fieldset>
        )}
      </div>
      {problem ? (
        <p role="alert" className="m-0 text-[11px] leading-[14px] font-semibold text-danger-text">
          {t(`admin.dashboard.range.problem.${problem}`, { max: MAX_RANGE_DAYS })}
        </p>
      ) : null}
    </div>
  );
}
