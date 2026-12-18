import {
  MANUAL_FX_RATE_BOUNDS,
  fxRateMovesMoreThan,
  type AdminConfirmationBody,
  type AdminFxRate,
  type ManualFxPair,
} from '@repo/shared';
import { useQuery } from '@tanstack/react-query';
import { BadgeCheck } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import { requestConfirmation } from '../../lib/api/confirmations';
import { NotSentError, adminFieldCode } from '../../lib/api/errors';
import { listFxHistory } from '../../lib/api/reads';
import { setFxRate } from '../../lib/api/writes-fx';
import { formatBps } from '../../lib/format';
import { pendingFields } from '../../lib/idempotency';
import { qk } from '../../lib/query-keys';
import { FormField } from '../catalog/FormField';
import { actionFieldCode } from '../common/action-error-text';
import { ConfirmCodeStep } from '../common/ConfirmCodeStep';
import { ReasonDialog } from '../common/ReasonDialog';
import { useAdminAction } from '../common/use-admin-action';
import { useCodeStep } from '../common/use-code-step';
import {
  marketRate,
  pairText,
  rateInBounds,
  signedMoveBps,
  sourceKind,
  typedRate,
} from './fx-rates-model';
import { RateAge } from './RateAge';

const KIND = 'fx.set';
/** One page of the pair's history: the newest live row is in it while the sync runs at all. */
const MARKET_PAGE = 100;

interface Props {
  pair: ManualFxPair;
  /** The newest stored rate of the pair, whatever its source. */
  last: AdminFxRate | null;
  now: number;
  /** `FX_MAX_AGE_MS` and `FX_MAX_JUMP_BPS` of the settings. */
  maxAgeMs: number;
  jumpBps: number;
  onOpenChange: (open: boolean) => void;
}

const sentText = (value: string | boolean | undefined) => (typeof value === 'string' ? value : '');

/**
 * The owner confirms a rate (`POST /admin/fx`, the panel's `fx:set`). The rate is always typed
 * twice. Only the server knows its whole rule (the manual and derived rates of the last 24 h too),
 * so a far rate is warned about here, and the code step opens when the API asks for it
 * (OTP_REQUIRED) and is bound to the pair and rate.
 */
export function FxConfirmDialog({ pair, last, now, maxAgeMs, jumpBps, onOpenChange }: Props) {
  const t = useTranslations();
  const act = useAdminAction();
  const action = act.idOf(KIND, pair);
  const [sent] = useState(() => pendingFields(action));
  const [text, setText] = useState(sentText(sent?.rate));
  const [retype, setRetype] = useState(sentText(sent?.retype));
  const [touched, setTouched] = useState(false);
  // The rate the API asked a code for, and the one it then said needs none (another sync moved on).
  const [codeFor, setCodeFor] = useState<string | null>(null);
  const [waivedFor, setWaivedFor] = useState<string | null>(null);

  const rate = typedRate(text);
  const bounds = MANUAL_FX_RATE_BOUNDS[pair];
  const inBounds = rate !== null && rateInBounds(pair, rate);
  const retyped = rate !== null && typedRate(retype) === rate;
  const mismatch = retype !== '' && !retyped;
  const needsCode = rate !== null && codeFor === rate;
  const confirmation: AdminConfirmationBody | null =
    needsCode && inBounds && retyped ? { action: KIND, pair, rate } : null;
  const code = useCodeStep(confirmation);
  const waived = rate !== null && waivedFor === rate;

  const name = pairText(pair);
  const [base = '', quote = ''] = pair.split('_');
  const move =
    rate !== null && inBounds && last !== null ? signedMoveBps(pair, last.rate, rate) : null;
  const history = useQuery({
    queryKey: qk.settings.fxHistory({ pair, page: 1, limit: MARKET_PAGE }),
    queryFn: ({ signal }) => listFxHistory({ pair, page: 1, limit: MARKET_PAGE }, signal),
  });
  const market = marketRate(pair, history.data?.items ?? []);
  // The server's rule for the live rate (M-1): such a write always takes the code.
  const jump =
    rate !== null &&
    inBounds &&
    market !== null &&
    fxRateMovesMoreThan(pair, market.rate, rate, jumpBps);

  const requestCode = async (body: AdminConfirmationBody) => {
    setWaivedFor(null);
    try {
      return await requestConfirmation(body);
    } catch (error) {
      if (adminFieldCode(error, 'action') === 'OTP_NOT_REQUIRED') setWaivedFor(rate);
      throw error;
    }
  };

  const rateError = !touched
    ? null
    : rate === null
      ? t('admin.pricing.confirm.invalid')
      : inBounds
        ? null
        : t('admin.pricing.confirm.bounds', { min: bounds.min, max: bounds.max });

  return (
    <ReasonDialog
      action={action}
      open
      onOpenChange={onOpenChange}
      title={t('admin.pricing.confirm.title', { pair: name })}
      description={t('admin.pricing.confirm.body', { minutes: Math.round(maxAgeMs / 60_000) })}
      icon={BadgeCheck}
      submitLabel={t('admin.pricing.confirm.cta')}
      actor={act.actor}
      extraValid={inBounds && retyped && (!needsCode || waived || code.otp !== null)}
      fields={{ rate: text, retype }}
      onOutcomeFound={(applied) => act.found(KIND, applied)}
      onRestart={code.reset}
      onSubmit={async ({ reason, idempotencyKey }) => {
        if (rate === null || !inBounds || !retyped) throw new NotSentError();
        try {
          const result = await setFxRate(
            {
              pair,
              rate,
              reason,
              confirmRate: rate,
              ...(code.otp === null ? {} : { otp: code.otp }),
            },
            idempotencyKey,
          );
          const other = pairText(pair === 'TON_USDT' ? 'USDT_UZS' : 'TON_USDT');
          act.finished(
            KIND,
            result,
            result.derived === null
              ? t('admin.pricing.confirm.noDerived', {
                  pair: name,
                  rate: result.fxRate.rate,
                  other,
                })
              : t('admin.pricing.confirm.result', { pair: name, rate: result.fxRate.rate }),
          );
        } catch (error) {
          if (actionFieldCode(error) === 'OTP_REQUIRED') {
            // The form's alert says a code is needed; the step opens under it.
            setWaivedFor(null);
            setCodeFor(rate);
          } else {
            code.refused(error);
          }
          throw error;
        }
      }}
    >
      <dl className="m-0 grid grid-cols-2 gap-x-3 gap-y-2 rounded-sm bg-muted px-3 py-2.5 text-xs leading-4 sm:grid-cols-4">
        <Fact label={t('admin.pricing.confirm.last')}>
          {last === null ? t('admin.pricing.rates.none') : last.rate}
        </Fact>
        <Fact label={t('admin.pricing.confirm.source')}>
          {last === null ? '—' : t(`admin.pricing.rates.source.${sourceKind(last.source)}`)}
        </Fact>
        <Fact label={t('admin.pricing.confirm.age')}>
          {last === null ? '—' : <RateAge rate={last} now={now} />}
        </Fact>
        <Fact label={t('admin.pricing.confirm.diff')}>
          {move === null ? '—' : `${move > 0 ? '+' : ''}${formatBps(move)}%`}
        </Fact>
      </dl>
      <FormField
        label={t('admin.pricing.confirm.field', { pair: name })}
        value={text}
        onChange={setText}
        onBlur={() => setTouched(true)}
        hint={t('admin.pricing.confirm.hint', { base, quote, example: last?.rate ?? bounds.min })}
        error={rateError}
        inputMode="decimal"
        code
      />
      {jump ? (
        <p
          role="status"
          className="m-0 rounded-sm bg-warning-soft px-3 py-2.5 text-xs leading-4 font-bold text-warning-text"
        >
          {t('admin.pricing.confirm.jump', { percent: formatBps(jumpBps) })}
        </p>
      ) : null}
      <FormField
        label={t('admin.pricing.confirm.retype')}
        value={retype}
        onChange={setRetype}
        hint={t('admin.pricing.confirm.retypeHint')}
        error={mismatch ? t('admin.pricing.confirm.mismatch') : null}
        inputMode="decimal"
        code
      />
      {confirmation === null ? (
        needsCode ? null : (
          <p className="m-0 text-[11px] leading-[15px] font-semibold text-foreground-muted">
            {t('admin.pricing.confirm.codeLater')}
          </p>
        )
      ) : (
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

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <dt className="font-semibold text-foreground-secondary">{label}</dt>
      <dd className="m-0 font-extrabold break-words tabular-nums">{children}</dd>
    </div>
  );
}
