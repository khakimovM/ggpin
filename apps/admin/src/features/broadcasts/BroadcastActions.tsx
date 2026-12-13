import type { AdminBroadcast } from '@repo/shared';
import { Button, Icon } from '@repo/ui';
import { CircleCheck, Send, UserRound, XCircle } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { broadcastStep, type BroadcastStep } from '../../lib/api/broadcasts';
import { requestConfirmation } from '../../lib/api/confirmations';
import { NotSentError } from '../../lib/api/errors';
import { formatDateTime } from '../../lib/format';
import { ConfirmCodeStep } from '../common/ConfirmCodeStep';
import { Panel } from '../common/Panel';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { useCodeStep } from '../common/use-code-step';
import { useAudienceCount } from './broadcast-queries';
import { useAudienceLabel } from './use-audience-label';

const KIND = {
  test: 'broadcasts.test',
  send: 'broadcasts.send',
  cancel: 'broadcasts.cancel',
} as const;

interface Props {
  broadcast: AdminBroadcast;
  /** The form has unsaved edits: the test and the send would use the saved text. */
  dirty: boolean;
}

/** The send dialog's count, fresh from the audience endpoint while the dialog is open. */
function SendCount({
  broadcast,
  count,
}: {
  broadcast: AdminBroadcast;
  count: ReturnType<typeof useAudienceCount>;
}) {
  const t = useTranslations();
  const audienceLabel = useAudienceLabel();
  if (count.failed) {
    return (
      <p role="alert" className="m-0 text-xs leading-4 font-bold text-danger-text">
        {t('admin.broadcast.actions.sendDialog.countFailed')}{' '}
        <Button
          type="button"
          variant="outline"
          size="sm"
          loading={count.retrying}
          onClick={count.retry}
        >
          {t('admin.states.retry')}
        </Button>
      </p>
    );
  }
  if (count.count === undefined) {
    return (
      <p role="status" className="m-0 text-xs leading-4 font-bold text-foreground-muted">
        {t('admin.broadcast.actions.sendDialog.counting')}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-1.5 rounded-[10px] bg-muted px-3 py-2.5 text-xs leading-[18px] font-bold">
      <p className="m-0">
        {t('admin.broadcast.actions.sendDialog.body', {
          count: count.count,
          audience: audienceLabel(broadcast.audience),
        })}
      </p>
      <p className={count.count === 0 ? 'm-0 text-danger-text' : 'm-0 text-foreground-muted'}>
        {count.count === 0
          ? t('admin.broadcast.actions.sendDialog.empty')
          : t('admin.broadcast.actions.sendDialog.after')}
      </p>
    </div>
  );
}

/**
 * OWNER's steps on a broadcast (docs/07 «Rassilka»): «O‘zimga test» (uz and ru to the owner's own
 * Telegram), «Yuborish» only after a test of the saved text, with a confirmation that names the
 * fresh recipient count and the step-up code from the bot (D-106), «Bekor qilish» while DRAFT or
 * SENDING. Hidden for other roles (UX only).
 */
export function BroadcastActions({ broadcast, dirty }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const [open, setOpen] = useState<BroadcastStep | null>(null);
  const [testedAt, setTestedAt] = useState<string | null>(null);
  const draft = broadcast.status === 'DRAFT';
  const can = {
    test: draft && act.can('broadcasts.test'),
    send: draft && act.can('broadcasts.send'),
    cancel: (draft || broadcast.status === 'SENDING') && act.can('broadcasts.cancel'),
  };
  const count = useAudienceCount(broadcast.audience, open === 'send');
  const sendBinding = { action: 'broadcasts.send', targetId: broadcast.id } as const;
  const code = useCodeStep(can.send ? sendBinding : null);
  if (!can.test && !can.send && !can.cancel) return null;
  const tested = broadcast.testSentAt !== null;
  const sendReady = tested && !dirty;
  const dialog = (step: BroadcastStep) => ({
    action: act.idOf(KIND[step], broadcast.id),
    open: open === step,
    onOpenChange: (next: boolean) => setOpen(next ? step : null),
    actor: act.actor,
    textField: 'none' as const,
    onOutcomeFound: (applied: Parameters<typeof act.found>[1]) => act.found(KIND[step], applied),
  });
  const run = async (
    step: BroadcastStep,
    idempotencyKey: string,
    detail?: string,
    body?: Parameters<typeof broadcastStep>[3],
  ) => {
    const result = await broadcastStep(broadcast.id, step, idempotencyKey, body);
    act.finished(KIND[step], result, detail);
    return result;
  };
  const note = dirty
    ? t('admin.broadcast.actions.saveFirst')
    : !tested && can.send
      ? t('admin.broadcast.actions.testFirst')
      : null;

  return (
    <Panel title={t('admin.broadcast.actions.title')}>
      {testedAt !== null && broadcast.testSentAt === testedAt ? (
        <p
          role="status"
          className="m-0 flex items-start gap-2 rounded-[10px] bg-success-soft px-3 py-2 text-xs leading-4 font-bold text-success-text"
        >
          <Icon icon={CircleCheck} size={14} className="mt-px flex-none" />
          {t('admin.broadcast.actions.testDone')}
        </p>
      ) : tested && draft ? (
        <p className="m-0 text-xs leading-4 font-semibold text-foreground-secondary">
          {t('admin.broadcast.actions.testedAt', {
            time: formatDateTime(broadcast.testSentAt ?? ''),
          })}
        </p>
      ) : null}
      {note === null ? null : (
        <p className="m-0 text-xs leading-4 font-semibold text-warning-text">{note}</p>
      )}
      {draft ? (
        <p className="m-0 text-[11px] leading-[15px] font-semibold text-foreground-muted">
          {t('admin.broadcast.actions.rules')}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-end gap-2">
        {can.cancel ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setOpen('cancel')}>
            <Icon icon={XCircle} size={14} />
            {t('admin.broadcast.actions.cancel')}
          </Button>
        ) : null}
        {can.test ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={dirty}
            onClick={() => setOpen('test')}
          >
            <Icon icon={UserRound} size={14} />
            {t('admin.broadcast.actions.test')}
          </Button>
        ) : null}
        {can.send ? (
          <Button type="button" size="sm" disabled={!sendReady} onClick={() => setOpen('send')}>
            <Icon icon={Send} size={14} />
            {t('admin.broadcast.actions.send')}
          </Button>
        ) : null}
      </div>
      {can.test ? (
        <ReasonDialog
          {...dialog('test')}
          title={t('admin.broadcast.actions.testDialog.title')}
          description={t('admin.broadcast.actions.testDialog.body')}
          icon={UserRound}
          submitLabel={t('admin.broadcast.actions.testDialog.cta')}
          onSubmit={async ({ idempotencyKey }) => {
            const result = await run('test', idempotencyKey, t('admin.broadcast.actions.testDone'));
            setTestedAt(result.broadcast.testSentAt);
          }}
        />
      ) : null}
      {can.send ? (
        <ReasonDialog
          {...dialog('send')}
          title={t('admin.broadcast.actions.sendDialog.title')}
          icon={Send}
          submitLabel={t('admin.broadcast.actions.sendDialog.cta')}
          extraValid={
            sendReady && count.count !== undefined && count.count > 0 && code.otp !== null
          }
          onRestart={code.reset}
          onSubmit={async ({ idempotencyKey }) => {
            if (!sendReady || code.otp === null) throw new NotSentError();
            try {
              await run('send', idempotencyKey, t('admin.broadcast.actions.started'), {
                otp: code.otp,
              });
            } catch (error) {
              code.refused(error);
              throw error;
            }
          }}
        >
          <SendCount broadcast={broadcast} count={count} />
          <ConfirmCodeStep
            key={code.binding}
            requestCode={() => requestConfirmation(sendBinding)}
            onChange={code.setOtp}
            problem={code.problem}
            onCodeRequested={code.clearProblem}
          />
        </ReasonDialog>
      ) : null}
      {can.cancel ? (
        <ReasonDialog
          {...dialog('cancel')}
          tone="danger"
          title={t('admin.broadcast.actions.cancelDialog.title')}
          description={t(
            draft
              ? 'admin.broadcast.actions.cancelDialog.bodyDraft'
              : 'admin.broadcast.actions.cancelDialog.bodySending',
          )}
          icon={XCircle}
          submitLabel={t('admin.broadcast.actions.cancelDialog.cta')}
          onSubmit={async ({ idempotencyKey }) => {
            await run('cancel', idempotencyKey, t('admin.broadcast.actions.cancelled'));
          }}
        />
      ) : null}
    </Panel>
  );
}
