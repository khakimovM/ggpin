import type { AdminBroadcast } from '@repo/shared';
import { Button, Icon } from '@repo/ui';
import { Save } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';
import { useTranslations } from 'use-intl';
import {
  BROADCAST_CREATE_TARGET,
  createBroadcast,
  updateBroadcast,
} from '../../lib/api/broadcasts';
import { NotSentError } from '../../lib/api/errors';
import { Panel } from '../common/Panel';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { AudiencePicker } from './AudiencePicker';
import { BroadcastButtonFields } from './BroadcastButtonFields';
import { BroadcastImageField } from './BroadcastImageField';
import { BroadcastTextFields } from './BroadcastTextFields';
import {
  audienceOf,
  canonicalUrl,
  draftBody,
  draftIssues,
  draftOf,
  hasIssues,
  sameDraft,
  type BroadcastDraft,
} from './broadcast-draft';

interface Props {
  /** The saved draft; null on the «new» screen. */
  broadcast: AdminBroadcast | null;
  draft: BroadcastDraft;
  setDraft: Dispatch<SetStateAction<BroadcastDraft>>;
  /** A save answered (the «new» screen moves to the created broadcast). */
  onSaved?: (broadcast: AdminBroadcast) => void;
}

/**
 * Compose or edit a DRAFT (OWNER): texts, the optional button and picture, the audience. «Saqlash»
 * sends the whole draft (POST new, PATCH an existing one, which clears the test) after a
 * confirmation without a reason field: the broadcast bodies carry none.
 */
export function BroadcastForm({ broadcast, draft, setDraft, onSaved }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const [saving, setSaving] = useState(false);
  const [touched, setTouched] = useState(false);
  const saved = draftOf(broadcast);
  const issues = draftIssues(draft);
  const body = draftBody(draft);
  const dirty = broadcast === null || !sameDraft(draft, saved);
  const set = (patch: Partial<BroadcastDraft>) => setDraft((prev) => ({ ...prev, ...patch }));
  const touch = () => setTouched(true);
  const kind = broadcast === null ? 'broadcasts.create' : 'broadcasts.update';
  const target = broadcast?.id ?? BROADCAST_CREATE_TARGET;
  const isNew = broadcast === null;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      <Panel title={t('admin.broadcast.form.content')}>
        <BroadcastTextFields
          textUz={draft.textUz}
          textRu={draft.textRu}
          hasImage={draft.image !== null}
          issues={issues}
          showRequired={touched}
          onChange={(field, value) => setDraft((prev) => ({ ...prev, [field]: value }))}
          onBlur={touch}
        />
        <BroadcastImageField
          value={draft.image}
          saved={saved.image}
          // Functional: the upload answers after an await, when this render's draft may be stale.
          onChange={(image) => setDraft((prev) => ({ ...prev, image }))}
        />
        <BroadcastButtonFields
          values={draft}
          issues={issues}
          showIncomplete={touched}
          onChange={(field, value) => setDraft((prev) => ({ ...prev, [field]: value }))}
          onUrlBlur={() =>
            setDraft((prev) => ({ ...prev, buttonUrl: canonicalUrl(prev.buttonUrl) }))
          }
          onBlur={touch}
        />
      </Panel>
      <Panel>
        <AudiencePicker
          value={draft}
          audience={audienceOf(draft)}
          daysInvalid={issues.days !== null}
          onChange={set}
        />
        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-3">
          <span
            className="mr-auto text-xs leading-4 font-bold text-foreground-muted"
            aria-live="polite"
          >
            {touched && hasIssues(issues)
              ? t('admin.broadcast.form.fixErrors')
              : !isNew && dirty
                ? `${t('admin.broadcast.form.unsaved')} · ${t('admin.broadcast.form.retestNote')}`
                : isNew
                  ? null
                  : t('admin.broadcast.form.noChanges')}
          </span>
          {isNew ? null : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!dirty}
              onClick={() => setDraft(saved)}
            >
              {t('admin.broadcast.form.reset')}
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            disabled={!dirty}
            onClick={() => {
              setTouched(true);
              if (body !== null) setSaving(true);
            }}
          >
            <Icon icon={Save} size={14} />
            {t('admin.broadcast.form.save')}
          </Button>
        </div>
      </Panel>
      <ReasonDialog
        action={act.idOf(kind, target)}
        open={saving}
        onOpenChange={setSaving}
        title={t(
          isNew ? 'admin.broadcast.form.dialog.titleNew' : 'admin.broadcast.form.dialog.titleEdit',
        )}
        description={t(
          isNew ? 'admin.broadcast.form.dialog.bodyNew' : 'admin.broadcast.form.dialog.bodyEdit',
        )}
        icon={Save}
        submitLabel={t('admin.broadcast.form.dialog.cta')}
        actor={act.actor}
        textField="none"
        extraValid={body !== null}
        onOutcomeFound={(applied) => act.found(kind, applied)}
        onSubmit={async ({ idempotencyKey }) => {
          if (body === null) throw new NotSentError();
          const result =
            broadcast === null
              ? await createBroadcast(body, idempotencyKey)
              : await updateBroadcast(broadcast.id, body, idempotencyKey);
          act.finished(kind, result);
          onSaved?.(result.broadcast);
        }}
      />
    </div>
  );
}
