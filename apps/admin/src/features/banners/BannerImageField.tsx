import { Button, Icon } from '@repo/ui';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { MEDIA_MAX_KB } from '../catalog/product-image-file';
import { MediaPickerField } from '../common/MediaPickerField';
import type { DraftImage } from './banner-draft';

interface Props {
  value: DraftImage | null;
  /** The saved picture (to offer going back to it after a remove or a new upload). */
  saved: DraftImage | null;
  onChange: (image: DraftImage | null) => void;
}

/**
 * The banner picture (D-105) on the shared picker: upload through `POST /admin/media`, then its
 * sha256 goes into the draft; saving the banner attaches it. With a picture the round badge shows
 * it instead of the glyph.
 */
export function BannerImageField({ value, saved, onChange }: Props) {
  const t = useTranslations();
  const changed = (value?.sha256 ?? null) !== (saved?.sha256 ?? null);
  // The picker's upload confirmation is a dialog with its own form, portalled but still inside this
  // editor's form in the React tree: its submit must not bubble on and save the banner.
  return (
    <div onSubmit={(event) => event.stopPropagation()}>
      <MediaPickerField
        texts={{
          label: t('admin.banner.form.image.label'),
          previewAlt: t('admin.banner.form.image.previewAlt'),
          chosenAlt: t('admin.banner.form.image.chosenAlt'),
          pick: t('admin.banner.form.image.pick'),
          pickAnother: t('admin.banner.form.image.pickAnother'),
          upload: t('admin.banner.form.image.upload'),
          discard: t('admin.banner.form.image.discard'),
          chosen: (file) => t('admin.banner.form.image.chosen', file),
          issue: (issue) => t(`admin.banner.form.image.${issue}`, { maxKb: MEDIA_MAX_KB }),
          dialogTitle: t('admin.banner.form.image.dialog.title'),
          dialogBody: (file) => t('admin.banner.form.image.dialog.body', file),
          dialogCta: t('admin.banner.form.image.dialog.cta'),
          uploaded: t('admin.banner.form.image.uploaded'),
        }}
        currentSrc={value?.src ?? null}
        currentLine={
          value === null ? t('admin.banner.form.image.none') : t('admin.banner.form.image.attached')
        }
        note={
          changed
            ? t('admin.banner.form.image.notSaved')
            : t('admin.banner.form.image.hint', { maxKb: MEDIA_MAX_KB })
        }
        error={null}
        extraActions={
          <>
            {value === null ? null : (
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
                <Icon icon={Trash2} size={14} />
                {t('admin.banner.form.image.remove')}
              </Button>
            )}
            {changed && saved !== null ? (
              <Button type="button" variant="ghost" size="sm" onClick={() => onChange(saved)}>
                <Icon icon={RotateCcw} size={14} />
                {t('admin.banner.form.image.restore')}
              </Button>
            ) : null}
          </>
        }
        onUploaded={(media, dataUrl) => onChange({ sha256: media.sha256, src: dataUrl })}
      />
    </div>
  );
}
