import type { BroadcastAudience } from '@repo/shared';
import { useTranslations } from 'use-intl';

/** "Hammasi", "Til: o‘zbekcha", "Oxirgi 30 kunda faol", "Xarid qilganlar". */
export function useAudienceLabel(): (audience: BroadcastAudience) => string {
  const t = useTranslations();
  return (audience) => {
    switch (audience.kind) {
      case 'all':
        return t('admin.broadcast.audience.all');
      case 'locale':
        return t('admin.broadcast.audience.labelLocale', { locale: audience.locale });
      case 'active':
        return t('admin.broadcast.audience.labelActive', { days: audience.days });
      case 'buyers':
        return t('admin.broadcast.audience.buyers');
    }
  };
}
