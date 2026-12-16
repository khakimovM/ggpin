import { PROMO_TOTAL_MAX_BPS } from '@repo/shared';
import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { bpsToPercentText } from './sku-form-model';
import type { MarkupPlan } from './markup-all-model';

/** Old markups listed one by one; a catalog with more different ones gets a closing line. */
const MAX_GROUPS = 6;

/** "15% → 10%: 40 ta paket": what the bulk markup changes and what it leaves alone. */
export function MarkupPlanView({ plan, toBps }: { plan: MarkupPlan; toBps: number }) {
  const t = useTranslations();
  const to = bpsToPercentText(toBps);
  const shown = plan.groups.slice(0, MAX_GROUPS);
  const rest = plan.groups.slice(MAX_GROUPS).reduce((sum, group) => sum + group.count, 0);
  return (
    <div className="flex flex-col gap-1.5 rounded-sm bg-muted px-3 py-2.5 text-xs leading-4 font-semibold">
      {plan.changing === 0 ? (
        <p className="m-0">
          {plan.packages.length === 0
            ? t('admin.catalog.markupAll.noFormula')
            : t('admin.catalog.markupAll.nothing', { percent: to })}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 font-bold tabular-nums">
          {shown.map((group) => (
            <li key={group.fromBps}>
              {t('admin.catalog.markupAll.group', {
                from: bpsToPercentText(group.fromBps),
                to,
                count: group.count,
              })}
            </li>
          ))}
          {rest > 0 ? <li>{t('admin.catalog.markupAll.more', { to, count: rest })}</li> : null}
        </ul>
      )}
      {plan.inactive > 0 ? (
        <p className="m-0 text-foreground-secondary">
          {t('admin.catalog.markupAll.inactive', { count: plan.inactive })}
        </p>
      ) : null}
      {plan.changing > 0 && plan.same > 0 ? (
        <p className="m-0 text-foreground-secondary">
          {t('admin.catalog.markupAll.same', { count: plan.same, percent: to })}
        </p>
      ) : null}
      {plan.changing > 0 && toBps < PROMO_TOTAL_MAX_BPS ? (
        // Only a warning: the owner may want a low price (the minimum margin still holds).
        <p
          role="status"
          className="m-0 flex items-start gap-2 rounded-sm bg-warning-soft px-3 py-2.5 font-bold text-warning-text"
        >
          <TriangleAlert size={15} aria-hidden="true" className="mt-px flex-none" />
          <span>
            {t('admin.catalog.markupAll.low', { percent: bpsToPercentText(PROMO_TOTAL_MAX_BPS) })}
            {plan.noMargin > 0
              ? ` ${t('admin.catalog.markupAll.lowNoMargin', { count: plan.noMargin })}`
              : ''}
          </span>
        </p>
      ) : null}
    </div>
  );
}
