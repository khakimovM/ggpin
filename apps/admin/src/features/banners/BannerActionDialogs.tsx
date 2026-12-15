import type { AdminBanner } from '@repo/shared';
import { Power, PowerOff, Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { deleteBanner, getBanner, updateBanner } from '../../lib/api/banners';
import { NotSentError, isOutcomeUnknown } from '../../lib/api/errors';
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
 * Switch a banner on or off from the list: an edit that sends the whole banner, as the API has it
 * at that moment, with `isActive` set to what the dialog promised (docs/04: PATCH replaces every
 * field). Already in that state (another tab switched it) → the same body, a no-op.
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
        // Audit L-2: the PATCH replaces every field, so the body comes from the banner as the API
        // has it now, not from the list's cached row (a newer edit would be undone).
        const fresh = await getBanner(banner.id).catch((error: unknown) => {
          // Nothing was written yet: a failed read is a plain failure, never an unknown outcome.
          throw isOutcomeUnknown(error) ? new NotSentError() : error;
        });
        const result = await updateBanner(
          banner.id,
          { ...toggledBody(fresh, turningOn), reason },
          idempotencyKey,
        );
        act.finished('banners.update', result);
      }}
    />
  );
}

/** Delete a banner for good (OWNER, with a reason); the store stops showing it within ~2 minutes (HTTP cache + the page's staleTime). */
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
