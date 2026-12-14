import { BANNER_SORT_MAX, type AdminBanner } from '@repo/shared';
import { Switch } from '@repo/ui';
import { ImagePlus, SquarePen } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { BANNER_CREATE_TARGET, createBanner, updateBanner } from '../../lib/api/banners';
import { NotSentError } from '../../lib/api/errors';
import { pendingFields } from '../../lib/idempotency';
import { FormField } from '../catalog/FormField';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { BannerContentFields } from './BannerContentFields';
import { BannerImageField } from './BannerImageField';
import { BannerLookFields } from './BannerLookFields';
import { BannerPreview } from './BannerPreview';
import {
  canonicalHref,
  draftBody,
  draftIssues,
  draftOf,
  emptyDraft,
  hasIssues,
  type BannerDraft,
} from './banner-draft';
import { draftFromFields, fieldsOf } from './banner-fields';

interface Props {
  /** The banner to edit; null adds a new one. */
  banner: AdminBanner | null;
  /** The order number a new banner starts with (after the last one). */
  nextSort: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function BannerEditDialog(props: Props) {
  return props.open ? <BannerEditOpen {...props} /> : null;
}

/**
 * Add or edit a banner (OWNER): texts in both languages, the optional button, the picture or the
 * glyph, the colour, the order and the switch, with the live preview of the store's strip. The
 * whole banner is sent (docs/04: an edit replaces every field) with a reason for the audit log.
 */
function BannerEditOpen({ banner, nextSort, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const kind = banner === null ? 'banners.create' : 'banners.update';
  const action = act.idOf(kind, banner?.id ?? BANNER_CREATE_TARGET);
  const saved = banner === null ? emptyDraft(nextSort) : draftOf(banner);
  const [draft, setDraft] = useState<BannerDraft>(() =>
    draftFromFields(pendingFields(action), saved),
  );
  const [touched, setTouched] = useState(false);
  const issues = draftIssues(draft);
  const body = draftBody(draft);
  const set = (patch: Partial<BannerDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const touch = () => setTouched(true);
  const sortError =
    issues.sortOrder === null ? null : t('admin.banner.form.sortInvalid', { max: BANNER_SORT_MAX });
  return (
    <ReasonDialog
      action={action}
      open
      onOpenChange={onOpenChange}
      className="max-w-[760px]"
      title={t(banner === null ? 'admin.banner.dialog.titleNew' : 'admin.banner.dialog.titleEdit')}
      description={t(
        banner === null ? 'admin.banner.dialog.bodyNew' : 'admin.banner.dialog.bodyEdit',
      )}
      icon={banner === null ? ImagePlus : SquarePen}
      submitLabel={t('admin.banner.dialog.cta')}
      actor={act.actor}
      extraValid={body !== null}
      fields={fieldsOf(draft)}
      onOutcomeFound={(applied) => act.found(kind, applied)}
      onSubmit={async ({ reason, idempotencyKey }) => {
        setTouched(true);
        if (body === null) throw new NotSentError();
        const sent = { ...body, reason };
        const result =
          banner === null
            ? await createBanner(sent, idempotencyKey)
            : await updateBanner(banner.id, sent, idempotencyKey);
        act.finished(kind, result);
      }}
    >
      <div className="flex min-w-0 flex-col gap-4 border-t border-border pt-3.5">
        <BannerPreview draft={draft} />
        <BannerContentFields
          draft={draft}
          issues={issues}
          showWaiting={touched}
          onChange={(field, value) => setDraft((prev) => ({ ...prev, [field]: value }))}
          onHrefBlur={() =>
            setDraft((prev) => ({ ...prev, buttonHref: canonicalHref(prev.buttonHref) }))
          }
          onBlur={touch}
        />
        <BannerImageField
          value={draft.image}
          saved={saved.image}
          // Functional: the upload answers after an await, when this render's draft may be stale.
          onChange={(image) => setDraft((prev) => ({ ...prev, image }))}
        />
        <BannerLookFields
          theme={draft.theme}
          icon={draft.icon}
          hasImage={draft.image !== null}
          onTheme={(theme) => set({ theme })}
          onIcon={(icon) => set({ icon })}
        />
        <div className="grid grid-cols-1 items-start gap-2.5 sm:grid-cols-2">
          <FormField
            label={t('admin.banner.form.sortOrder')}
            value={draft.sortOrder}
            onChange={(sortOrder) => set({ sortOrder })}
            onBlur={touch}
            hint={t('admin.banner.form.sortHint')}
            error={sortError}
            code
            inputMode="numeric"
            maxLength={8}
          />
          <div className="flex min-h-11 items-center gap-2.5 self-center sm:mt-4">
            <Switch
              checked={draft.isActive}
              onCheckedChange={(isActive) => set({ isActive })}
              label={t('admin.banner.form.isActive')}
            />
            <span className="text-xs leading-4 font-bold">
              {t(draft.isActive ? 'admin.banner.form.activeOn' : 'admin.banner.form.activeOff')}
            </span>
          </div>
        </div>
        {/* The save stays disabled while the draft has a problem: say why, in words. */}
        {hasIssues(issues) ? (
          <p
            role="status"
            className={
              touched
                ? 'm-0 text-xs leading-4 font-bold text-danger-text'
                : 'm-0 text-xs leading-4 font-bold text-foreground-muted'
            }
          >
            {t(touched ? 'admin.banner.form.fixErrors' : 'admin.banner.form.fillRequired')}
          </p>
        ) : null}
      </div>
    </ReasonDialog>
  );
}
