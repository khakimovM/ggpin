import { Info } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { MockGroupName } from '../../env-schema';
import { isGroupMocked } from '../../lib/api/client';

/**
 * Says that the screen shows the dev server's sample data. Only while the screen's endpoint group
 * is answered by the in-browser mock: a production build never mocks, so there (and on a dev
 * server talking to the real API) the data is real and the note stays away.
 */
export function MockNote({ group }: { group: MockGroupName }) {
  const t = useTranslations();
  if (!isGroupMocked(group)) return null;
  return (
    <p className="m-0 flex items-center gap-2 rounded-[10px] bg-info-soft px-3 py-2 text-xs leading-4 font-semibold text-info-text">
      <Info size={14} aria-hidden="true" />
      {t('admin.states.apiLater')}
    </p>
  );
}
