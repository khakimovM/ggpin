import {
  ADMIN_FX_PAIRS,
  ADMIN_MANUAL_FX_PAIRS,
  FX_MAX_AGE_MS,
  FX_MAX_JUMP_BPS,
  type AdminFxRate,
  type AdminSettingsResponse,
  type ManualFxPair,
} from '@repo/shared';
import { Button, Icon, Skeleton, cn } from '@repo/ui';
import { useQueries, useQuery } from '@tanstack/react-query';
import { BadgeCheck, SlidersHorizontal, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { useAdmin } from '../../app/admin-context';
import { getFxGuard, listFxHistory } from '../../lib/api/reads';
import { qk } from '../../lib/query-keys';
import { useNow } from '../../lib/use-now';
import { LoadError } from '../common/ListStates';
import { NOTICE_BOX } from '../common/notice-box';
import { Panel } from '../common/Panel';
import { Tag } from '../common/Tag';
import { FxConfirmDialog } from './FxConfirmDialog';
import { FxLimitDialog } from './FxLimitDialog';
import {
  fxAlert,
  pairText,
  rateState,
  sourceKind,
  type FxAlert,
  type FxPair,
  type RateState,
} from './fx-rates-model';
import { RateAge } from './RateAge';
import { RateGuard } from './RateGuard';

const REFRESH_MS = 60_000;
const TICK_MS = 15_000;
const TONE: Record<RateState, 'ok' | 'warn' | 'bad'> = { fresh: 'ok', soon: 'warn', stale: 'bad' };

type Items = AdminSettingsResponse['items'];
const settingOf = (items: Items, key: Items[number]['key'], fallback: number) =>
  Number(items.find((item) => item.key === key)?.value ?? fallback);

const isManualPair = (pair: FxPair): pair is ManualFxPair =>
  ADMIN_MANUAL_FX_PAIRS.some((one) => one === pair);

/**
 * The newest rate of every pair, how old it is, and (OWNER) the button that confirms one. When a
 * rate is too old to sell by, or is no longer refreshed, the line above says what stops and when.
 * Judged from `fx/history` and `settings` only: a stale supplier COST is not visible here.
 * Under each sourced rate: what the live sync compares the next one with (`fx/guard`), and for TON
 * the button that changes its jump limit. A failed guard read never hides the rates.
 */
export function CurrentRates({ settings }: { settings: Items }) {
  const t = useTranslations();
  const { permissions } = useAdmin();
  const canSet = permissions.includes('fx.set');
  const canLimit = permissions.includes('fx.jumpLimit');
  const now = useNow(TICK_MS);
  const [open, setOpen] = useState<ManualFxPair | null>(null);
  const [limitOpen, setLimitOpen] = useState(false);
  const maxAgeMs = settingOf(settings, 'FX_MAX_AGE_MS', FX_MAX_AGE_MS);
  const jumpBps = settingOf(settings, 'FX_MAX_JUMP_BPS', FX_MAX_JUMP_BPS);
  const queries = useQueries({
    queries: ADMIN_FX_PAIRS.map((pair) => {
      const params = { pair, page: 1, limit: 1 };
      return {
        queryKey: qk.settings.fxHistory(params),
        queryFn: ({ signal }: { signal: AbortSignal }) => listFxHistory(params, signal),
        refetchInterval: REFRESH_MS,
      };
    }),
  });
  const guard = useQuery({
    queryKey: qk.settings.fxGuard(),
    queryFn: ({ signal }) => getFxGuard(signal),
    refetchInterval: REFRESH_MS,
  });
  const guardOf = (pair: FxPair) => guard.data?.pairs.find((row) => row.pair === pair) ?? null;
  const failed = queries.find((query) => query.isError && query.data === undefined);
  const loaded = queries.every((query) => query.data !== undefined);
  const last = (pair: FxPair): AdminFxRate | null =>
    queries[ADMIN_FX_PAIRS.indexOf(pair)]?.data?.items[0] ?? null;
  const alert = loaded
    ? fxAlert(
        { USDT_UZS: last('USDT_UZS'), TON_USDT: last('TON_USDT'), TON_UZS: last('TON_UZS') },
        now,
        maxAgeMs,
      )
    : null;
  const retry = () => {
    for (const query of queries) if (query.isError) void query.refetch();
  };
  return (
    <>
      {alert === null ? null : <AlertLine alert={alert} maxAgeMs={maxAgeMs} canSet={canSet} />}
      <Panel title={t('admin.pricing.rates.title')}>
        {loaded ? (
          <ul className="m-0 grid list-none grid-cols-1 gap-3 p-0 md:grid-cols-3">
            {ADMIN_FX_PAIRS.map((pair) => {
              const rate = last(pair);
              const state = rateState(rate, now, maxAgeMs);
              const rule = guardOf(pair);
              return (
                <li
                  key={pair}
                  className="flex min-w-0 flex-col gap-2 rounded-sm border border-border p-3"
                >
                  <span className="flex items-center justify-between gap-2">
                    <span className="text-xs leading-4 font-bold text-foreground-secondary">
                      {pairText(pair)}
                    </span>
                    <Tag tone={TONE[state]}>{t(`admin.pricing.rates.state.${state}`)}</Tag>
                  </span>
                  <span className="text-lg leading-6 font-extrabold break-all tabular-nums">
                    {rate === null ? t('admin.pricing.rates.none') : rate.rate}
                  </span>
                  {rate === null ? null : (
                    <span className="text-[11px] leading-[15px] font-semibold text-foreground-muted">
                      {t(`admin.pricing.rates.source.${sourceKind(rate.source)}`)} ·{' '}
                      <RateAge rate={rate} now={now} />
                    </span>
                  )}
                  {rule === null ? null : <RateGuard guard={rule} />}
                  {guard.isError && guard.data === undefined && isManualPair(pair) ? (
                    <span className="text-[11px] leading-[15px] font-semibold text-warning-text">
                      {t('admin.pricing.guard.failed')}
                    </span>
                  ) : null}
                  {canSet && isManualPair(pair) ? (
                    <Button
                      type="button"
                      size="sm"
                      variant={state === 'fresh' ? 'outline' : 'primary'}
                      aria-label={t('admin.pricing.rates.confirmFor', { pair: pairText(pair) })}
                      onClick={() => setOpen(pair)}
                      className="mt-auto self-start"
                    >
                      <Icon icon={BadgeCheck} size={14} />
                      {t('admin.pricing.rates.confirm')}
                    </Button>
                  ) : null}
                  {canLimit && pair === 'TON_USDT' && guard.data !== undefined ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setLimitOpen(true)}
                      className="self-start"
                    >
                      <Icon icon={SlidersHorizontal} size={14} />
                      {t('admin.pricing.limit.open')}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        ) : failed ? (
          <LoadError
            error={failed.error}
            onRetry={retry}
            retrying={queries.some((query) => query.isFetching)}
          />
        ) : (
          <div
            role="status"
            aria-label={t('admin.states.loading')}
            className="grid gap-3 md:grid-cols-3"
          >
            <Skeleton className="h-32 rounded-sm" />
            <Skeleton className="h-32 rounded-sm" />
            <Skeleton className="h-32 rounded-sm" />
          </div>
        )}
      </Panel>
      {limitOpen && guard.data !== undefined ? (
        <FxLimitDialog
          limit={guard.data.jumpLimit}
          guard={guardOf('TON_USDT')}
          onOpenChange={setLimitOpen}
        />
      ) : null}
      {open === null ? null : (
        <FxConfirmDialog
          key={open}
          pair={open}
          last={last(open)}
          now={now}
          maxAgeMs={maxAgeMs}
          jumpBps={jumpBps}
          onOpenChange={(next) => {
            if (!next) setOpen(null);
          }}
        />
      )}
    </>
  );
}

function AlertLine({
  alert,
  maxAgeMs,
  canSet,
}: {
  alert: FxAlert;
  maxAgeMs: number;
  canSet: boolean;
}) {
  const t = useTranslations();
  const affected = t(`admin.pricing.rates.alert.affected.${alert.affected}`);
  const pairs = alert.pairs.map(pairText).join(', ');
  const stale = alert.state === 'stale';
  return (
    <div
      // `soon` counts minutes down: a live region would read it out every minute.
      role={stale ? 'alert' : 'note'}
      className={cn(
        NOTICE_BOX,
        stale ? 'bg-danger-soft text-danger-text' : 'bg-warning-soft text-warning-text',
      )}
    >
      <Icon icon={TriangleAlert} size={16} className="mt-px flex-none" />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="font-extrabold">
          {stale
            ? t('admin.pricing.rates.alert.staleTitle', { affected })
            : t('admin.pricing.rates.alert.soonTitle', { affected, left: alert.leftMin })}
        </span>
        <span className="text-xs leading-4 font-semibold">
          {stale
            ? t('admin.pricing.rates.alert.stale', { pairs, max: Math.round(maxAgeMs / 60_000) })
            : t('admin.pricing.rates.alert.soon', { pairs, since: alert.sinceMin })}{' '}
          {t(`admin.pricing.rates.alert.${canSet ? 'owner' : 'other'}`)}
        </span>
      </span>
    </div>
  );
}
