import { MEDIA_MAX_SIDE_PX } from '@repo/shared';
import { Button, Icon, cn } from '@repo/ui';
import { ImageIcon, ImageUp, RotateCcw, Upload, X } from 'lucide-react';
import { useId, useRef, useState, type ChangeEvent } from 'react';
import { useTranslations } from 'use-intl';
import { MEDIA_TARGET_ID, uploadMedia } from '../../lib/api/writes-catalog';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import {
  MEDIA_ACCEPT,
  MEDIA_MAX_KB,
  adminMediaSrc,
  fileIssue,
  kilobytes,
  readChosenImage,
  type ChosenImage,
  type FileIssue,
} from './product-image-file';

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
 * The product picture (D-105): the current one, a file picker (PNG, JPEG, WEBP), the chosen
 * file's preview and its upload. The upload asks only for a confirmation (its reason is optional
 * in docs/04, like the reorder's dialog without a text field), then puts the picture's `/media/`
 * path into the draft: the product's own «Saqlash» (with its reason) attaches it.
 */
export function ProductImageField({ value, saved, onChange, error }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<ChosenImage | null>(null);
  const [issue, setIssue] = useState<FileIssue | 'readFailed' | null>(null);
  const [uploading, setUploading] = useState(false);
  // The file the open dialog sends: stays while the dialog closes, even after the pick is cleared.
  const [sending, setSending] = useState<ChosenImage | null>(null);
  // The just-uploaded picture is previewed from its bytes: no round trip, and it works in mock mode.
  const [uploaded, setUploaded] = useState<{ url: string; dataUrl: string } | null>(null);
  const canUpload = act.can('catalog.mediaUpload');

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Cleared, so choosing the same file again fires a change too.
    event.target.value = '';
    if (file === undefined) return;
    const refused = fileIssue(file);
    setIssue(refused);
    setChosen(null);
    if (refused !== null) return;
    try {
      setChosen(await readChosenImage(file));
    } catch {
      setIssue('readFailed');
    }
  };

  const current =
    uploaded !== null && uploaded.url === value ? uploaded.dataUrl : adminMediaSrc(value);
  const preview = chosen?.dataUrl ?? current;
  const note =
    issue === null ? null : t(`admin.catalog.edit.imageField.${issue}`, { maxKb: MEDIA_MAX_KB });

  return (
    <div className="flex min-w-0 flex-col gap-[5px]">
      <span
        id={`${id}-label`}
        className="text-[11px] leading-[14px] font-extrabold text-foreground-secondary"
      >
        {t('admin.catalog.edit.image')}
      </span>
      <div
        role="group"
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-note`}
        className="flex flex-wrap items-start gap-3"
      >
        <div
          className={cn(
            'grid size-24 flex-none place-items-center overflow-hidden rounded-[9px] border-[1.5px] bg-muted text-foreground-muted',
            error === null ? 'border-input-border' : 'border-danger',
          )}
        >
          {preview === null ? (
            <Icon icon={ImageIcon} size={24} />
          ) : (
            <img
              src={preview}
              alt={t(
                chosen === null
                  ? 'admin.catalog.edit.imageField.previewAlt'
                  : 'admin.catalog.edit.imageField.chosenAlt',
              )}
              className="size-full object-contain"
            />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="m-0 min-w-0 text-xs leading-4 font-bold break-all text-foreground-secondary">
            {chosen !== null ? (
              t('admin.catalog.edit.imageField.chosen', {
                name: chosen.name,
                sizeKb: kilobytes(chosen.sizeBytes),
              })
            ) : value === '' ? (
              t('admin.catalog.edit.imageField.none')
            ) : current === null ? (
              <>
                {t('admin.catalog.edit.imageField.asset')}:{' '}
                <code className="font-mono font-bold">{value}</code>
              </>
            ) : (
              <code className="font-mono font-bold">{value}</code>
            )}
          </p>
          {canUpload ? (
            <div className="flex flex-wrap gap-2">
              <input
                ref={input}
                id={`${id}-file`}
                type="file"
                accept={MEDIA_ACCEPT}
                tabIndex={-1}
                aria-hidden="true"
                className="sr-only"
                onChange={(event) => void pick(event)}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => input.current?.click()}
              >
                <Icon icon={ImageUp} size={14} />
                {t(
                  chosen === null
                    ? 'admin.catalog.edit.imageField.pick'
                    : 'admin.catalog.edit.imageField.pickAnother',
                )}
              </Button>
              {chosen === null ? null : (
                <>
                  <Button
                    type="button"
                    size="sm"
                    onClick={() => {
                      setSending(chosen);
                      setUploading(true);
                    }}
                  >
                    <Icon icon={Upload} size={14} />
                    {t('admin.catalog.edit.imageField.upload')}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setChosen(null)}>
                    <Icon icon={X} size={14} />
                    {t('admin.catalog.edit.imageField.discard')}
                  </Button>
                </>
              )}
              {chosen === null && value !== saved ? (
                <Button type="button" variant="ghost" size="sm" onClick={() => onChange(saved)}>
                  <Icon icon={RotateCcw} size={14} />
                  {t('admin.catalog.edit.imageField.restore')}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
      <span
        id={`${id}-note`}
        role={note === null ? undefined : 'alert'}
        className={cn(
          'text-[11px] leading-[15px] font-semibold',
          note === null && error === null ? 'text-foreground-muted' : 'text-danger-text',
        )}
      >
        {note ??
          error ??
          (value !== saved && chosen === null
            ? t('admin.catalog.edit.imageField.notSaved')
            : t('admin.catalog.edit.imageHint', {
                maxKb: MEDIA_MAX_KB,
                maxPx: MEDIA_MAX_SIDE_PX,
              }))}
      </span>
      {sending === null ? null : (
        <ReasonDialog
          action={act.idOf('catalog.mediaUpload', MEDIA_TARGET_ID)}
          open={uploading}
          onOpenChange={setUploading}
          title={t('admin.catalog.edit.imageField.dialog.title')}
          description={t('admin.catalog.edit.imageField.dialog.body', {
            name: sending.name,
            sizeKb: kilobytes(sending.sizeBytes),
          })}
          icon={Upload}
          submitLabel={t('admin.catalog.edit.imageField.dialog.cta')}
          actor={act.actor}
          textField="none"
          // The void said APPLIED: the picture is stored, but its path is unknown here. The file
          // stays chosen; uploading it again answers the same picture without a new audit row.
          onOutcomeFound={(applied) => act.found('catalog.mediaUpload', applied)}
          onSubmit={async ({ idempotencyKey }) => {
            const result = await uploadMedia({ fileBase64: sending.base64 }, idempotencyKey);
            act.finished(
              'catalog.mediaUpload',
              result,
              t('admin.catalog.edit.imageField.uploaded'),
            );
            setUploaded({ url: result.media.url, dataUrl: sending.dataUrl });
            setChosen(null);
            onChange(result.media.url);
          }}
        />
      )}
    </div>
  );
}
