import type { AdminBanner } from '@repo/shared';
import { Power, PowerOff, Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { deleteBanner, updateBanner } from '../../lib/api/banners';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { toggledBody } from './banner-draft';

interface Props {
  banner: AdminBanner;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * The switch has its own registry entry (as the product switch, CR A2): the editor writes the same
 * `banners.update` on the same banner with another body, so an unknown outcome of one must not
 * hand its key and reason to the other.
 */
export const toggleTargetOf = (bannerId: string) => `${bannerId}-active`;

/**
 * Switch a banner on or off from the list: an edit that sends the whole banner with `isActive`
 * flipped (docs/04: PATCH replaces every field).
 */
export function BannerToggleDialog({ banner, open, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const turningOn = !banner.isActive;
  return (
    <ReasonDialog
      action={act.idOf('banners.update', toggleTargetOf(banner.id))}
      // The audit row names the banner itself, not the registry's `-active` target.
      voidTargetId={banner.id}
      open={open}
      onOpenChange={onOpenChange}
      title={t(turningOn ? 'admin.banner.toggle.onTitle' : 'admin.banner.toggle.offTitle')}
      description={t(turningOn ? 'admin.banner.toggle.onBody' : 'admin.banner.toggle.offBody', {
        title: banner.titleUz,
      })}
      icon={turningOn ? Power : PowerOff}
      submitLabel={t(turningOn ? 'admin.banner.toggle.onCta' : 'admin.banner.toggle.offCta')}
      actor={act.actor}
      fields={{ isActive: !banner.isActive }}
      onOutcomeFound={(applied) => act.found('banners.update', applied)}
      onSubmit={async ({ reason, idempotencyKey }) => {
        const result = await updateBanner(
          banner.id,
          { ...toggledBody(banner), reason },
          idempotencyKey,
        );
        act.finished('banners.update', result);
      }}
    />
  );
}

/** Delete a banner for good (OWNER, with a reason); the store stops showing it within a minute. */
export function BannerDeleteDialog({ banner, open, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  return (
    <ReasonDialog
      action={act.idOf('banners.delete', banner.id)}
      open={open}
      onOpenChange={onOpenChange}
      tone="danger"
      title={t('admin.banner.delete.title')}
      description={t('admin.banner.delete.body', { title: banner.titleUz })}
      icon={Trash2}
      submitLabel={t('admin.banner.delete.cta')}
      actor={act.actor}
      onOutcomeFound={(applied) => act.found('banners.delete', applied)}
      onSubmit={async ({ reason, idempotencyKey }) => {
        const result = await deleteBanner(banner.id, { reason }, idempotencyKey);
        act.finished('banners.delete', result);
      }}
    />
  );
}
