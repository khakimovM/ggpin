import type { BroadcastStatus } from '@repo/shared';
import { useTranslations } from 'use-intl';
import { Tag, type TagTone } from '../common/Tag';

const TONE: Record<BroadcastStatus, TagTone> = {
  DRAFT: 'mute',
  SENDING: 'info',
  DONE: 'ok',
  CANCELLED: 'warn',
};

/** A broadcast's status in words (never the raw enum). */
export function BroadcastStatusTag({ status }: { status: BroadcastStatus }) {
  const t = useTranslations();
  return <Tag tone={TONE[status]}>{t(`admin.broadcast.status.${status}`)}</Tag>;
}
