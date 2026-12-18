import type { AdminConfirmationBody, AdminFxGuardPair, AdminFxGuardResponse } from '@repo/shared';
import { cn } from '@repo/ui';
import { ShieldAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { requestConfirmation } from '../../lib/api/confirmations';
import { NotSentError, adminFieldCode } from '../../lib/api/errors';
import { setFxJumpLimit } from '../../lib/api/writes-fx';
import { pendingFields } from '../../lib/idempotency';
import { FormField } from '../catalog/FormField';
import { bpsToPercentText } from '../catalog/sku-form-model';
import { actionFieldCode } from '../common/action-error-text';
import { ConfirmCodeStep } from '../common/ConfirmCodeStep';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { useCodeStep } from '../common/use-code-step';
import { limitRefusesCurrent, plainRate, typedLimit } from './fx-guard-model';

const KIND = 'fx.jumpLimit';
/** The limit is one setting: its action and key are named by the pair it guards. */
const TARGET = 'TON_USDT';

interface Props {
  limit: AdminFxGuardResponse['jumpLimit'];
  /** The guard of TON/USDT: says whether a lower limit would refuse today's rate. */
  guard: AdminFxGuardPair | null;
  onOpenChange: (open: boolean) => void;
}

/**
 * The owner changes how far the live TON rate may move in 24 h (`POST /admin/fx/jump-limit`).
 * Raising it loosens a guard and takes the code at once; lowering takes the reason only, and says
 * beforehand when today's rate would not pass the new limit.
 */
export function FxLimitDialog({ limit, guard, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const action = act.idOf(KIND, TARGET);
  const [text, setText] = useState(() => {
    const sent = pendingFields(action)?.percent;
    return typeof sent === 'string' ? sent : '';
  });
  const [touched, setTouched] = useState(false);
  // Another owner lowered the limit meanwhile: the API asks for the code this page did not expect.
  const [codeFor, setCodeFor] = useState<number | null>(null);
  const [waivedFor, setWaivedFor] = useState<number | null>(null);

  const typed = typedLimit(text, limit);
  const bps = 'bps' in typed ? typed.bps : null;
  const raises = typed.kind === 'raise';
  const needsCode = bps !== null && (raises || codeFor === bps) && waivedFor !== bps;
  const confirmation: AdminConfirmationBody | null =
    needsCode && bps !== null ? { action: KIND, maxJumpBps: bps } : null;
  const code = useCodeStep(confirmation);

  const min = bpsToPercentText(limit.minBps);
  const max = bpsToPercentText(limit.maxBps);
  const current = bpsToPercentText(limit.maxJumpBps);
  const refuses = bps !== null && guard !== null && limitRefusesCurrent(guard, bps);

  const requestCode = async (body: AdminConfirmationBody) => {
    try {
      return await requestConfirmation(body);
    } catch (error) {
      if (adminFieldCode(error, 'action') === 'OTP_NOT_REQUIRED') setWaivedFor(bps);
      throw error;
    }
  };

  return (
    <ReasonDialog
      action={action}
      open
      onOpenChange={onOpenChange}
      title={t('admin.pricing.limit.title')}
      description={t('admin.pricing.limit.body')}
      icon={ShieldAlert}
      submitLabel={t('admin.pricing.limit.cta')}
      actor={act.actor}
      extraValid={bps !== null && (!needsCode || code.otp !== null)}
      fields={{ percent: text }}
      onOutcomeFound={(applied) => act.found(KIND, applied)}
      onRestart={code.reset}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (bps === null) throw new NotSentError();
        try {
          const otp = code.otp === null ? {} : { otp: code.otp };
          const result = await setFxJumpLimit({ maxJumpBps: bps, reason, ...otp }, idempotencyKey);
          act.finished(
            KIND,
            result,
            t('admin.pricing.limit.result', {
              from: bpsToPercentText(result.previousBps),
              to: bpsToPercentText(result.maxJumpBps),
            }),
          );
        } catch (error) {
          if (actionFieldCode(error) === 'OTP_REQUIRED') {
            setWaivedFor(null);
            setCodeFor(bps);
          } else {
            code.refused(error);
          }
          throw error;
        }
      }}
    >
      <FormField
        label={t('admin.pricing.limit.field')}
        value={text}
        onChange={setText}
        onBlur={() => setTouched(true)}
        hint={t('admin.pricing.limit.hint', {
          min,
          max,
          current,
          normal: bpsToPercentText(limit.defaultBps),
        })}
        error={
          typed.kind === 'same'
            ? t('admin.pricing.limit.same')
            : touched && typed.kind !== 'raise' && typed.kind !== 'lower'
              ? t('admin.pricing.limit.invalid', { min, max })
              : null
        }
        inputMode="decimal"
        suffix="%"
        code
      />
      {refuses && guard.current !== null && guard.anchors !== null ? (
        <Note tone="danger">
          {t('admin.pricing.limit.refuses', {
            rate: plainRate(guard.current.rate),
            low: plainRate(guard.anchors.low),
            high: plainRate(guard.anchors.high),
          })}
        </Note>
      ) : null}
      {raises ? <Note tone="warning">{t('admin.pricing.limit.raise')}</Note> : null}
      {confirmation === null ? null : (
        <ConfirmCodeStep
          key={code.binding}
          requestCode={() => requestCode(confirmation)}
          onChange={code.setOtp}
          problem={code.problem}
          onCodeRequested={code.clearProblem}
        />
      )}
    </ReasonDialog>
  );
}

function Note({ tone, children }: { tone: 'danger' | 'warning'; children: string }) {
  return (
    <p
      role="status"
      className={cn(
        'm-0 rounded-sm px-3 py-2.5 text-xs leading-4 font-bold',
        tone === 'danger' ? 'bg-danger-soft text-danger-text' : 'bg-warning-soft text-warning-text',
      )}
    >
      {children}
    </p>
  );
}
