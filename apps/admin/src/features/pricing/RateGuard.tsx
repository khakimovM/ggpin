import type { AdminFxGuardPair } from '@repo/shared';
import type { ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { bpsToPercentText } from '../catalog/sku-form-model';
import { plainRate } from './fx-guard-model';

/**
 * What the live sync compares the next rate of this pair with (`GET /admin/fx/guard`): the lowest
 * and highest rate of its window, the limit in force and the rates it accepts now.
 */
export function RateGuard({ guard }: { guard: AdminFxGuardPair }) {
  const t = useTranslations();
  const { anchors, accepts, downsideBps } = guard;
  const percent = bpsToPercentText(guard.maxJumpBps);
  const range = ({ low, high }: { low: string; high: string }) =>
    `${plainRate(low)} – ${plainRate(high)}`;
  return (
    <div className="flex flex-col gap-1.5 text-[11px] leading-[15px] font-semibold">
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1">
        {anchors === null ? null : (
          <Line label={t(`admin.pricing.guard.${anchors.ownerAt === null ? 'window' : 'since'}`)}>
            {range(anchors)}
          </Line>
        )}
        <Line label={t('admin.pricing.guard.limit')}>
          {downsideBps === null
            ? t('admin.pricing.guard.jump', { percent })
            : t('admin.pricing.guard.jumpDown', { percent, down: bpsToPercentText(downsideBps) })}
        </Line>
        {accepts === null ? null : (
          <Line label={t('admin.pricing.guard.accepts')}>{range(accepts)}</Line>
        )}
      </dl>
      {accepts === null ? (
        <p className="m-0 text-warning-text">
          {t(`admin.pricing.guard.${anchors === null ? 'noAnchor' : 'noneFits'}`)}
        </p>
      ) : null}
    </div>
  );
}

function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-foreground-secondary">{label}</dt>
      <dd className="m-0 text-right font-extrabold break-words tabular-nums">{children}</dd>
    </>
  );
}
