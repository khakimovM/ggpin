import { Button, Icon } from '@repo/ui';
import { RotateCcw, Trash2 } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { MediaPickerField } from '../common/MediaPickerField';
import { MEDIA_MAX_KB } from '../catalog/product-image-file';
import type { DraftImage } from './broadcast-draft';

interface Props {
  value: DraftImage | null;
  /** The saved picture (to offer going back to it after a remove or a new upload). */
  saved: DraftImage | null;
  onChange: (image: DraftImage | null) => void;
}

/**
 * The broadcast picture (D-106) on the shared picker: upload through `POST /admin/media`, then the
 * picture's sha256 goes into the draft; «Saqlash» attaches it. With a picture the text becomes its
 * caption (1024 characters), which the text counters show.
 */
export function BroadcastImageField({ value, saved, onChange }: Props) {
  const t = useTranslations();
  const changed = (value?.sha256 ?? null) !== (saved?.sha256 ?? null);
  return (
    <MediaPickerField
      texts={{
        label: t('admin.broadcast.form.image.label'),
        previewAlt: t('admin.broadcast.form.image.previewAlt'),
        chosenAlt: t('admin.broadcast.form.image.chosenAlt'),
        pick: t('admin.broadcast.form.image.pick'),
        pickAnother: t('admin.broadcast.form.image.pickAnother'),
        upload: t('admin.broadcast.form.image.upload'),
        discard: t('admin.broadcast.form.image.discard'),
        chosen: (file) => t('admin.broadcast.form.image.chosen', file),
        issue: (issue) => t(`admin.broadcast.form.image.${issue}`, { maxKb: MEDIA_MAX_KB }),
        dialogTitle: t('admin.broadcast.form.image.dialog.title'),
        dialogBody: (file) => t('admin.broadcast.form.image.dialog.body', file),
        dialogCta: t('admin.broadcast.form.image.dialog.cta'),
        uploaded: t('admin.broadcast.form.image.uploaded'),
      }}
      currentSrc={value?.src ?? null}
      currentLine={
        value === null
          ? t('admin.broadcast.form.image.none')
          : t('admin.broadcast.form.image.attached')
      }
      note={
        changed
          ? t('admin.broadcast.form.image.notSaved')
          : t('admin.broadcast.form.image.hint', { maxKb: MEDIA_MAX_KB })
      }
      error={null}
      extraActions={
        <>
          {value === null ? null : (
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
              <Icon icon={Trash2} size={14} />
              {t('admin.broadcast.form.image.remove')}
            </Button>
          )}
          {changed && saved !== null ? (
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(saved)}>
              <Icon icon={RotateCcw} size={14} />
              {t('admin.broadcast.form.image.restore')}
            </Button>
          ) : null}
        </>
      }
      onUploaded={(media, dataUrl) => onChange({ sha256: media.sha256, src: dataUrl })}
    />
  );
}
