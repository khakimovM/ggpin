import type { AdminBroadcast } from '@repo/shared';
import { useState, type ReactNode } from 'react';
import { BroadcastForm } from './BroadcastForm';
import { BroadcastPreview, type PreviewMessage } from './BroadcastPreview';
import { draftOf, sameDraft, type BroadcastDraft } from './broadcast-draft';

export function previewOfDraft(draft: BroadcastDraft): PreviewMessage {
  const anyButton = [draft.buttonTextUz, draft.buttonTextRu, draft.buttonUrl].some(
    (value) => value.trim() !== '',
  );
  return {
    textUz: draft.textUz,
    textRu: draft.textRu,
    button: anyButton
      ? { textUz: draft.buttonTextUz, textRu: draft.buttonTextRu, url: draft.buttonUrl }
      : null,
    imageSrc: draft.image === null ? undefined : draft.image.src,
  };
}

interface Props {
  /** The saved draft; null on the «new» screen. Remount (key) when it changes on the server. */
  broadcast: AdminBroadcast | null;
  onSaved?: (broadcast: AdminBroadcast) => void;
  /** Above the preview (the detail's status and actions), told whether the draft has edits. */
  aside?: (dirty: boolean) => ReactNode;
}

/** The compose screen's layout (AdminOps.dc.html `broadcast`: form left, 360px preview right). */
export function BroadcastComposer({ broadcast, onSaved, aside }: Props) {
  const [draft, setDraft] = useState(() => draftOf(broadcast));
  const dirty = broadcast !== null && !sameDraft(draft, draftOf(broadcast));
  return (
    <div className="grid grid-cols-1 items-start gap-3 xl:grid-cols-[minmax(0,1fr)_360px]">
      <BroadcastForm broadcast={broadcast} draft={draft} setDraft={setDraft} onSaved={onSaved} />
      <div className="flex min-w-0 flex-col gap-3 xl:sticky xl:top-[calc(var(--shell-header-h)+20px)]">
        {aside?.(dirty)}
        <BroadcastPreview message={previewOfDraft(draft)} />
      </div>
    </div>
  );
}
