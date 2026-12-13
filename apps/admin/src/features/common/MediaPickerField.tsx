import type { AdminMedia } from '@repo/shared';
import { Button, Icon, cn } from '@repo/ui';
import { ImageIcon, ImageUp, Upload, X } from 'lucide-react';
import { useId, useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import { MEDIA_TARGET_ID, uploadMedia } from '../../lib/api/writes-catalog';
import {
  MEDIA_ACCEPT,
  fileIssue,
  kilobytes,
  readChosenImage,
  type ChosenImage,
  type FileIssue,
} from '../catalog/product-image-file';
import { ReasonDialog } from './ReasonDialog';
import { useAdminAction } from './use-admin-action';

/** A type alias, not an interface: it is passed as ICU values (an index-signature record). */
export type ChosenFileInfo = {
  name: string;
  sizeKb: number;
};

/** The texts of one picker (each screen names its own picture: product, broadcast). */
export interface MediaPickerTexts {
  label: string;
  /** Alt of the current (saved or uploaded) picture. */
  previewAlt: string;
  chosenAlt: string;
  pick: string;
  pickAnother: string;
  upload: string;
  discard: string;
  chosen: (file: ChosenFileInfo) => string;
  issue: (issue: FileIssue | 'readFailed') => string;
  dialogTitle: string;
  dialogBody: (file: ChosenFileInfo) => string;
  dialogCta: string;
  /** The toast's detail line after an upload. */
  uploaded: string;
}

interface Props {
  texts: MediaPickerTexts;
  /** Where the current picture loads from; null when there is none or it cannot be previewed. */
  currentSrc: string | null;
  /** The line about the current value while no file is chosen. */
  currentLine: ReactNode;
  /** The muted line under the field while nothing is wrong. */
  note: string;
  /** The draft's own refusal, shown under the field. */
  error: string | null;
  /** Buttons beside «pick» while no file is chosen (restore, remove). */
  extraActions?: ReactNode;
  /** The upload answered: the picture is stored, its bytes are `dataUrl` (for the preview). */
  onUploaded: (media: AdminMedia, dataUrl: string) => void;
}

/**
 * A picture upload (D-105): the current picture, a file picker (PNG, JPEG, WEBP, checked here as
 * UX only), the chosen file's preview and its upload through `POST /admin/media` after a
 * confirmation. The caller decides what the uploaded picture becomes (a path, a sha256).
 */
export function MediaPickerField({
  texts,
  currentSrc,
  currentLine,
  note,
  error,
  extraActions,
  onUploaded,
}: Props) {
  const act = useAdminAction();
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<ChosenImage | null>(null);
  const [issue, setIssue] = useState<FileIssue | 'readFailed' | null>(null);
  const [uploading, setUploading] = useState(false);
  // The file the open dialog sends: stays while the dialog closes, even after the pick is cleared.
  const [sending, setSending] = useState<ChosenImage | null>(null);
  const canUpload = act.can('catalog.mediaUpload');
  const info = (file: ChosenImage) => ({ name: file.name, sizeKb: kilobytes(file.sizeBytes) });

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

  const preview = chosen?.dataUrl ?? currentSrc;
  const problem = issue === null ? null : texts.issue(issue);

  return (
    <div className="flex min-w-0 flex-col gap-[5px]">
      <span
        id={`${id}-label`}
        className="text-[11px] leading-[14px] font-extrabold text-foreground-secondary"
      >
        {texts.label}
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
              alt={chosen === null ? texts.previewAlt : texts.chosenAlt}
              className="size-full object-contain"
            />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <p className="m-0 min-w-0 text-xs leading-4 font-bold break-all text-foreground-secondary">
            {chosen !== null ? texts.chosen(info(chosen)) : currentLine}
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
                {chosen === null ? texts.pick : texts.pickAnother}
              </Button>
              {chosen === null ? (
                extraActions
              ) : (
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
                    {texts.upload}
                  </Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => setChosen(null)}>
                    <Icon icon={X} size={14} />
                    {texts.discard}
                  </Button>
                </>
              )}
            </div>
          ) : null}
        </div>
      </div>
      <span
        id={`${id}-note`}
        role={problem === null ? undefined : 'alert'}
        className={cn(
          'text-[11px] leading-[15px] font-semibold',
          problem === null && error === null ? 'text-foreground-muted' : 'text-danger-text',
        )}
      >
        {problem ?? error ?? note}
      </span>
      {sending === null ? null : (
        <ReasonDialog
          action={act.idOf('catalog.mediaUpload', MEDIA_TARGET_ID)}
          open={uploading}
          onOpenChange={setUploading}
          title={texts.dialogTitle}
          description={texts.dialogBody(info(sending))}
          icon={Upload}
          submitLabel={texts.dialogCta}
          actor={act.actor}
          textField="none"
          // The void said APPLIED: the picture is stored, but its path is unknown here. The file
          // stays chosen; uploading it again answers the same picture without a new audit row.
          onOutcomeFound={(applied) => act.found('catalog.mediaUpload', applied)}
          onSubmit={async ({ idempotencyKey }) => {
            const result = await uploadMedia({ fileBase64: sending.base64 }, idempotencyKey);
            act.finished('catalog.mediaUpload', result, texts.uploaded);
            setChosen(null);
            onUploaded(result.media, sending.dataUrl);
          }}
        />
      )}
    </div>
  );
}
