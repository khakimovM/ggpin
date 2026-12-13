import { MEDIA_MAX_SIDE_PX } from '@repo/shared';
import { Button, Icon } from '@repo/ui';
import { RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { MediaPickerField } from '../common/MediaPickerField';
import { MEDIA_MAX_KB, adminMediaSrc } from './product-image-file';

interface Props {
  /** The draft's `imageUrl`. */
  value: string;
  /** The saved `imageUrl` (to offer going back to it). */
  saved: string;
  onChange: (path: string) => void;
  /** The draft's own refusal (the shared schema), shown under the field. */
  error: string | null;
}

/**
 * The product picture (D-105) on the shared picker: the upload asks only for a confirmation (its
 * reason is optional in docs/04), then puts the picture's `/media/` path into the draft: the
 * product's own «Saqlash» (with its reason) attaches it.
 */
export function ProductImageField({ value, saved, onChange, error }: Props) {
  const t = useTranslations();
  // The just-uploaded picture is previewed from its bytes: no round trip, and it works in mock mode.
  const [uploaded, setUploaded] = useState<{ url: string; dataUrl: string } | null>(null);
  const current =
    uploaded !== null && uploaded.url === value ? uploaded.dataUrl : adminMediaSrc(value);
  const currentLine =
    value === '' ? (
      t('admin.catalog.edit.imageField.none')
    ) : current === null ? (
      <>
        {t('admin.catalog.edit.imageField.asset')}:{' '}
        <code className="font-mono font-bold">{value}</code>
      </>
    ) : (
      <code className="font-mono font-bold">{value}</code>
    );
  return (
    <MediaPickerField
      texts={{
        label: t('admin.catalog.edit.image'),
        previewAlt: t('admin.catalog.edit.imageField.previewAlt'),
        chosenAlt: t('admin.catalog.edit.imageField.chosenAlt'),
        pick: t('admin.catalog.edit.imageField.pick'),
        pickAnother: t('admin.catalog.edit.imageField.pickAnother'),
        upload: t('admin.catalog.edit.imageField.upload'),
        discard: t('admin.catalog.edit.imageField.discard'),
        chosen: (file) => t('admin.catalog.edit.imageField.chosen', file),
        issue: (issue) => t(`admin.catalog.edit.imageField.${issue}`, { maxKb: MEDIA_MAX_KB }),
        dialogTitle: t('admin.catalog.edit.imageField.dialog.title'),
        dialogBody: (file) => t('admin.catalog.edit.imageField.dialog.body', file),
        dialogCta: t('admin.catalog.edit.imageField.dialog.cta'),
        uploaded: t('admin.catalog.edit.imageField.uploaded'),
      }}
      currentSrc={current}
      currentLine={currentLine}
      note={
        value !== saved
          ? t('admin.catalog.edit.imageField.notSaved')
          : t('admin.catalog.edit.imageHint', { maxKb: MEDIA_MAX_KB, maxPx: MEDIA_MAX_SIDE_PX })
      }
      error={error}
      extraActions={
        value !== saved ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => onChange(saved)}>
            <Icon icon={RotateCcw} size={14} />
            {t('admin.catalog.edit.imageField.restore')}
          </Button>
        ) : null
      }
      onUploaded={(media, dataUrl) => {
        setUploaded({ url: media.url, dataUrl });
        onChange(media.url);
      }}
    />
  );
}
