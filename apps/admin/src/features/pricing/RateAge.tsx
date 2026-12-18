import type { AdminFxRate } from '@repo/shared';
import { useTranslations } from 'use-intl';
import { formatDateTime } from '../../lib/format';
import { ageOf, ageParts } from './fx-rates-model';

/** "12 daqiqa oldin", with the exact Tashkent time as the tooltip. */
export function RateAge({ rate, now }: { rate: AdminFxRate; now: number }) {
  const t = useTranslations();
  const { unit, count } = ageParts(ageOf(rate, now));
  return (
    <time dateTime={rate.createdAt} title={formatDateTime(rate.createdAt)}>
      {t(`admin.pricing.rates.age.${unit}`, { count })}
    </time>
  );
}
