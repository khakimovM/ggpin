import { ArrowLeft } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { useTranslations } from 'use-intl';
import { PageHeader } from '../common/PageHeader';
import { SectionGate } from '../common/SectionGate';
import { TEXT_LINK } from '../common/link-style';
import { BroadcastComposer } from './BroadcastComposer';

/** `/broadcasts/new` (OWNER): compose a draft; saving opens it, where the test and send are. */
export function BroadcastNewPage() {
  const t = useTranslations();
  const navigate = useNavigate();
  return (
    <>
      <Link
        to="/broadcasts"
        className={`inline-flex items-center gap-1 self-start text-xs ${TEXT_LINK}`}
      >
        <ArrowLeft size={14} aria-hidden="true" />
        {t('admin.nav.broadcasts')}
      </Link>
      <SectionGate permission="broadcasts.create" title={t('admin.broadcast.form.newTitle')}>
        <PageHeader title={t('admin.broadcast.form.newTitle')} />
        <BroadcastComposer
          broadcast={null}
          onSaved={(created) => void navigate(`/broadcasts/${created.id}`, { replace: true })}
        />
      </SectionGate>
    </>
  );
}
