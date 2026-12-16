import type { AdminConfirmationBody, AdminProductDetailResponse } from '@repo/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Percent, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { requestConfirmation } from '../../lib/api/confirmations';
import { isApiError, NotSentError } from '../../lib/api/errors';
import { updateProductMarkup } from '../../lib/api/writes-catalog';
import { pendingFields } from '../../lib/idempotency';
import { qk } from '../../lib/query-keys';
import { CheckField } from '../common/CheckField';
import { ConfirmCodeStep } from '../common/ConfirmCodeStep';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { useCodeStep } from '../common/use-code-step';
import { FormField } from './FormField';
import { markupPlan } from './markup-all-model';
import { MarkupPlanView } from './MarkupPlanView';
import { bpsToPercentText, percentToBps } from './sku-form-model';

const KIND = 'catalog.productMarkup';

interface Props {
  product: AdminProductDetailResponse;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function MarkupAllDialog(props: Props) {
  return props.open ? <MarkupAllOpen {...props} /> : null;
}

const isStale = (error: unknown) => isApiError(error) && error.code === 'CATALOG_CHANGED';

/**
 * One markup for every formula package of the product (no frame in the handoff: built in the style
 * of the other action dialogs). The packages as this page shows them go with the request and are
 * bound into the code, so a page another admin made stale is refused (409 CATALOG_CHANGED): the
 * product is read again and the new list needs a new tick and a new code.
 */
function MarkupAllOpen({ product, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const queryClient = useQueryClient();
  const action = act.idOf(KIND, product.id);
  const [markup, setMarkup] = useState(() => {
    const sent = pendingFields(action)?.markup;
    return typeof sent === 'string' ? sent : '';
  });
  const [touched, setTouched] = useState(false);
  const markupBps = percentToBps(markup);
  const plan = markupBps === null ? null : markupPlan(product.skus, markupBps);
  const bound =
    markupBps === null || plan === null || plan.changing === 0
      ? null
      : { markupBps, packages: plan.packages };
  const confirmation: AdminConfirmationBody | null =
    bound === null ? null : { action: KIND, targetId: product.id, ...bound };
  const code = useCodeStep(confirmation);
  // The tick is for exactly this percent and these packages: anything else asks again.
  const [ackedFor, setAckedFor] = useState<string | null>(null);
  const acked = ackedFor === code.binding;
  // CATALOG_CHANGED. The tick and the code are dropped at once, not when the new list arrives: the
  // refused write has spent the code. The new `round` remounts the code step, its message included.
  const [stale, setStale] = useState(false);
  const [round, setRound] = useState(0);
  const listChanged = () => {
    code.reset();
    setAckedFor(null);
    setRound((value) => value + 1);
    void queryClient.invalidateQueries({ queryKey: qk.catalog.all() });
  };
  const requestCode = async (body: AdminConfirmationBody) => {
    setStale(false);
    try {
      return await requestConfirmation(body);
    } catch (error) {
      if (isStale(error)) {
        setStale(true);
        listChanged();
      }
      throw error;
    }
  };
  const fixed = product.skus.filter((sku) => sku.fixedPriceTiyin !== null).length;
  return (
    <ReasonDialog
      action={action}
      open
      onOpenChange={onOpenChange}
      title={t('admin.catalog.markupAll.title')}
      description={t('admin.catalog.markupAll.body', { product: product.nameUz })}
      icon={Percent}
      submitLabel={t('admin.catalog.markupAll.cta')}
      actor={act.actor}
      extraValid={bound !== null && acked && code.otp !== null}
      fields={{ markup }}
      onOutcomeFound={(applied) => act.found(KIND, applied)}
      onRestart={code.reset}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (bound === null || code.otp === null) throw new NotSentError();
        setStale(false);
        try {
          const body = { ...bound, reason, otp: code.otp };
          const result = await updateProductMarkup(product.id, body, idempotencyKey);
          act.finished(
            KIND,
            result,
            t('admin.catalog.markupAll.result', {
              product: product.nameUz,
              count: result.changedCount,
              percent: bpsToPercentText(bound.markupBps),
            }),
          );
        } catch (error) {
          code.refused(error);
          // The form shows the refusal itself.
          if (isStale(error)) listChanged();
          throw error;
        }
      }}
    >
      <FormField
        label={t('admin.catalog.markupAll.field')}
        value={markup}
        onChange={setMarkup}
        onBlur={() => setTouched(true)}
        hint={t('admin.catalog.sku.markupHint')}
        error={
          touched && markupBps === null
            ? t(`admin.catalog.form.${markup.trim() === '' ? 'required' : 'invalid'}`)
            : null
        }
        inputMode="decimal"
        suffix="%"
        code
      />
      {plan === null || markupBps === null ? null : (
        <MarkupPlanView plan={plan} toBps={markupBps} />
      )}
      <p className="m-0 text-[11px] leading-[15px] font-semibold text-foreground-muted">
        {fixed > 0 ? `${t('admin.catalog.markupAll.fixed', { count: fixed })} ` : ''}
        {t('admin.catalog.markupAll.keeps')}
      </p>
      {stale ? (
        <p
          role="alert"
          className="m-0 flex items-start gap-2 rounded-sm bg-warning-soft px-3 py-2.5 text-xs leading-4 font-bold text-warning-text"
        >
          <TriangleAlert size={15} aria-hidden="true" className="mt-px flex-none" />
          {t('errors.CATALOG_CHANGED')}
        </p>
      ) : null}
      {plan === null || confirmation === null ? null : (
        <>
          <CheckField
            tone="warning"
            label={t('admin.catalog.markupAll.ack', { count: plan.changing })}
            checked={acked}
            onChange={(value) => setAckedFor(value ? code.binding : null)}
          />
          <ConfirmCodeStep
            key={`${code.binding}:${String(round)}`}
            requestCode={() => requestCode(confirmation)}
            onChange={code.setOtp}
            problem={code.problem}
            onCodeRequested={code.clearProblem}
          />
        </>
      )}
    </ReasonDialog>
  );
}
