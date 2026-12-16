import type { AdminProductDetailResponse } from '@repo/shared';
import { PackagePlus, Pencil, TriangleAlert } from 'lucide-react';
import { useState, type ComponentProps } from 'react';
import { useTranslations } from 'use-intl';
import { isApiError, NotSentError } from '../../lib/api/errors';
import { formatTiyin } from '../../lib/format';
import { requestConfirmation } from '../../lib/api/confirmations';
import { createSku, updateSku } from '../../lib/api/writes-catalog';
import { pendingFields, type ActionFields } from '../../lib/idempotency';
import { useDebounced } from '../../lib/use-debounced';
import { CheckField } from '../common/CheckField';
import { ConfirmCodeStep } from '../common/ConfirmCodeStep';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { useCodeStep } from '../common/use-code-step';
import { actionFieldCode } from '../common/action-error-text';
import { skuCreateConfirmation, skuUpdateConfirmation } from './sku-price-confirmation';
import { FormField } from './FormField';
import { PricePreview } from './PricePreview';
import { shownPrice } from './price-preview-shown';
import {
  emptySkuDraft,
  fixedPriceToTiyin,
  minMarginToTiyin,
  percentToBps,
  skuCreateBody,
  skuDraftOf,
  skuIssues,
  skuUpdateChange,
  type SkuDraft,
  type SkuField,
} from './sku-form-model';
import { usePricePreview } from './use-price-preview';

type Sku = AdminProductDetailResponse['skus'][number];
type FieldExtra = Pick<ComponentProps<typeof FormField>, 'hint' | 'code' | 'inputMode' | 'suffix'>;

interface Props {
  product: AdminProductDetailResponse;
  /** The package to edit; null adds a new one. */
  sku: Sku | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function SkuEditDialog(props: Props) {
  return props.open ? <SkuEditOpen {...props} /> : null;
}

/** After an unknown outcome the fields come back as they were sent (memory only). */
function refill(sent: ActionFields | null, draft: SkuDraft): SkuDraft {
  if (sent === null) return draft;
  const text = (key: keyof SkuDraft) => {
    const value = sent[key];
    return typeof value === 'string' ? value : String(draft[key]);
  };
  return {
    tab: text('tab'),
    labelUz: text('labelUz'),
    labelRu: text('labelRu'),
    quantity: text('quantity'),
    supplierSku: text('supplierSku'),
    markup: text('markup'),
    minMargin: text('minMargin'),
    fixedPrice: text('fixedPrice'),
    isActive: typeof sent.isActive === 'boolean' ? sent.isActive : draft.isActive,
    sort: text('sort'),
  };
}

/**
 * A new package or an edit of one (plan S8b; no frame in the handoff: built in the style of the
 * other action dialogs). The markup is typed in percent and sent as whole basis points, the
 * minimum margin in so'm and sent as tiyin; an edit sends only the changed fields. While editing,
 * the price is previewed live with the typed markup, margin and fixed price (300 ms after the last
 * key). A fixed price below the floor (cost + worst-case rewards + network fee + minimum margin) may
 * be saved (D-87), but only after the owner ticks that the package will not sell until the cost
 * drops. A new size of a fixed-price package asks the owner to confirm that price again (SA L-2).
 */
function SkuEditOpen({ product, sku, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const kind = sku === null ? 'catalog.skuCreate' : 'catalog.skuUpdate';
  const action = act.idOf(kind, sku === null ? product.id : sku.id);
  const [draft, setDraft] = useState(() =>
    refill(
      pendingFields(action),
      sku === null ? emptySkuDraft(product.skus.length) : skuDraftOf(sku),
    ),
  );
  const set = (field: SkuField) => (value: string) => setDraft({ ...draft, [field]: value });
  const issues = skuIssues(draft, sku);
  const change = sku === null ? null : skuUpdateChange(sku, draft);
  const createBody = sku === null ? skuCreateBody(draft) : null;
  const valid = sku === null ? createBody !== null : change?.body != null;
  // K15 A-3: a changed price field needs the step-up code, bound to the prices sent.
  // CR fix 8: the API said OTP_REQUIRED though this page saw no need (a stale package): ask.
  const [forceCode, setForceCode] = useState(false);
  const priceConfirmation =
    sku === null
      ? createBody === null
        ? null
        : skuCreateConfirmation(product.id, createBody)
      : change?.body == null
        ? null
        : skuUpdateConfirmation(sku, change.body, forceCode);
  const code = useCodeStep(priceConfirmation);
  const typedMarkup = percentToBps(draft.markup);
  const typedMargin = minMarginToTiyin(draft.minMargin);
  const fixedParse = fixedPriceToTiyin(draft.fixedPrice);
  // undefined: not a valid fixed price yet; null: none (the formula prices the package).
  const typedFixed = fixedParse.ok ? fixedParse.tiyin : undefined;
  const markupBps = useDebounced(typedMarkup, 300);
  const minMarginTiyin = useDebounced(typedMargin, 300);
  const fixedPriceTiyin = useDebounced(typedFixed, 300);
  // A new quantity has no cost yet: the old price would mislead (CR A4), so no preview then.
  const previewSkuId = sku === null || change?.quantityChanged ? null : sku.id;
  const previewDraft =
    markupBps === null || minMarginTiyin === null || fixedPriceTiyin === undefined
      ? null
      : {
          markupBps,
          minMarginTiyin,
          ...(fixedPriceTiyin === null ? {} : { fixedPriceTiyin }),
        };
  const clearsFixed = sku?.fixedPriceTiyin != null && fixedPriceTiyin === null;
  const preview = usePricePreview(product.id, previewSkuId, previewDraft);
  // The floor gate (D-87): only a fixed price can sell below its floor. While the
  // preview of the values as typed is not in, saving waits; a 503 (no cost) does not block.
  const settled =
    markupBps === typedMarkup && minMarginTiyin === typedMargin && fixedPriceTiyin === typedFixed;
  const checksFloor = previewSkuId !== null && typeof typedFixed === 'string';
  // Only the floor asks for the tick: the TON limit (K7) is the cost's, no edit here changes it,
  // and the panel already says so.
  const belowFloor = preview.data !== undefined && shownPrice(preview.data, clearsFixed).belowFloor;
  // The tick holds for the fixed price and margin it was given for: a new one asks again.
  const ackKey = `${typedFixed ?? ''}|${typedMargin ?? ''}`;
  const [ackedFor, setAckedFor] = useState<string | null>(null);
  const acked = ackedFor === ackKey;
  // Any other failed preview (not the 503 "no cost yet") cannot tell whether the typed fixed price
  // sells: saving waits for an answer; the preview panel shows the error and a retry.
  const previewFailed =
    preview.isError && !(isApiError(preview.error) && preview.error.code === 'PRICE_UNAVAILABLE');
  const floorBlocked =
    checksFloor && (!settled || preview.isLoading || previewFailed || (belowFloor && !acked));
  // SA L-2: the fixed price was set for the old size. Kept for the new one, it is confirmed for
  // exactly the size and price typed now; clearing the field (the formula) needs no tick.
  const confirmsFixed = change?.fixedPriceToConfirm === true && typeof typedFixed === 'string';
  const sizeAckKey = `${draft.quantity}|${typedFixed ?? ''}`;
  const [sizeAckedFor, setSizeAckedFor] = useState<string | null>(null);
  const sizeBlocked = confirmsFixed && sizeAckedFor !== sizeAckKey;
  // A field says what is wrong only after the admin has left it (CR A5): a new package opens
  // with empty fields, not with a dialog full of errors.
  const [touched, setTouched] = useState<ReadonlySet<SkuField>>(() => new Set());
  const issueText = (name: SkuField) => {
    const issue = issues[name];
    return issue === undefined || !touched.has(name) ? null : t(`admin.catalog.form.${issue}`);
  };
  const field = (name: SkuField, label: string, extra: FieldExtra = {}) => (
    <FormField
      label={label}
      value={draft[name]}
      onChange={set(name)}
      onBlur={() => setTouched(new Set(touched).add(name))}
      error={issueText(name)}
      {...extra}
    />
  );
  const look = sku === null ? 'create' : 'edit';
  return (
    <ReasonDialog
      action={action}
      open
      onOpenChange={onOpenChange}
      title={t(`admin.catalog.sku.dialog.${look}.title`)}
      description={t(`admin.catalog.sku.dialog.${look}.body`, {
        product: product.nameUz,
        label: sku?.labelUz ?? '',
      })}
      icon={sku === null ? PackagePlus : Pencil}
      submitLabel={t(`admin.catalog.sku.dialog.${look}.cta`)}
      actor={act.actor}
      extraValid={
        valid && !floorBlocked && !sizeBlocked && (priceConfirmation === null || code.otp !== null)
      }
      fields={{ ...draft }}
      onOutcomeFound={(applied) => act.found(kind, applied)}
      onRestart={code.reset}
      onSubmit={async ({ reason, idempotencyKey }) => {
        const otp = priceConfirmation === null ? null : code.otp;
        const withOtp = otp === null ? {} : { otp };
        try {
          if (sku === null) {
            if (createBody === null) throw new NotSentError();
            const body = { ...createBody, reason, ...withOtp };
            act.finished(kind, await createSku(product.id, body, idempotencyKey));
            return;
          }
          if (change?.body == null) throw new NotSentError();
          const body = { ...change.body, reason, ...withOtp };
          act.finished(kind, await updateSku(sku.id, body, idempotencyKey));
        } catch (error) {
          code.refused(error);
          if (actionFieldCode(error) === 'OTP_REQUIRED') setForceCode(true);
          throw error;
        }
      }}
    >
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
        {field('labelUz', t('admin.catalog.sku.labelUz'))}
        {field('labelRu', t('admin.catalog.sku.labelRu'))}
        {field('quantity', t('admin.catalog.sku.quantity'), { inputMode: 'numeric', code: true })}
        {field('sort', t('admin.catalog.sku.sort'), { inputMode: 'numeric', code: true })}
        {field('supplierSku', t('admin.catalog.sku.supplier'), { code: true })}
        {field('tab', t('admin.catalog.sku.tab'), { hint: t('admin.catalog.sku.tabHint') })}
        {field('markup', t('admin.catalog.sku.markup'), {
          hint: t('admin.catalog.sku.markupHint'),
          inputMode: 'decimal',
          suffix: '%',
          code: true,
        })}
        {field('minMargin', t('admin.catalog.sku.minMargin'), {
          hint: t('admin.catalog.sku.minMarginHint'),
          inputMode: 'decimal',
          suffix: t('admin.dialogs.amount.som'),
          code: true,
        })}
        <div className="sm:col-span-2">
          {field('fixedPrice', t('admin.catalog.sku.fixedPrice'), {
            hint: t('admin.catalog.sku.fixedPriceHint'),
            inputMode: 'decimal',
            suffix: t('admin.dialogs.amount.som'),
            code: true,
          })}
        </div>
      </div>
      <CheckField
        label={t('admin.catalog.sku.active')}
        checked={draft.isActive}
        onChange={(isActive) => setDraft({ ...draft, isActive })}
      />
      {change?.quantityChanged ? (
        <p
          role="alert"
          className="m-0 flex items-start gap-2 rounded-sm bg-warning-soft px-3 py-2.5 text-xs leading-4 font-bold text-warning-text"
        >
          <TriangleAlert size={15} aria-hidden="true" className="mt-px flex-none" />
          {t('admin.catalog.sku.quantityWarn')}
        </p>
      ) : null}
      {confirmsFixed ? (
        <CheckField
          tone="warning"
          label={t('admin.catalog.sku.fixedQuantityConfirm', {
            price: `${formatTiyin(typedFixed)} ${t('admin.dialogs.amount.som')}`,
          })}
          checked={!sizeBlocked}
          onChange={(value) => setSizeAckedFor(value ? sizeAckKey : null)}
        />
      ) : null}
      {change?.empty ? (
        <p className="m-0 text-[11px] leading-[15px] font-semibold text-foreground-muted">
          {t('admin.catalog.form.noChanges')}
        </p>
      ) : null}
      {previewSkuId === null ? null : (
        <PricePreview
          productId={product.id}
          skuId={previewSkuId}
          draft={previewDraft}
          clearsFixed={clearsFixed}
        />
      )}
      {checksFloor && settled && belowFloor ? (
        <CheckField
          tone="warning"
          label={t('admin.catalog.sku.fixedBelowFloorConfirm')}
          checked={acked}
          onChange={(value) => setAckedFor(value ? ackKey : null)}
        />
      ) : null}
      {priceConfirmation === null ? null : (
        <ConfirmCodeStep
          key={code.binding}
          requestCode={() => requestConfirmation(priceConfirmation)}
          onChange={code.setOtp}
          problem={code.problem}
          onCodeRequested={code.clearProblem}
        />
      )}
    </ReasonDialog>
  );
}
