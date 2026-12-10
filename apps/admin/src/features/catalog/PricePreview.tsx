import { Skeleton } from '@repo/ui';
import { TriangleAlert } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { isApiError } from '../../lib/api/errors';
import type { PricePreviewDraft } from '../../lib/api/reads';
import { formatBps, formatCost } from '../../lib/format';
import { KeyValues } from '../common/KeyValues';
import { LoadError } from '../common/ListStates';
import { MoneyCell } from '../common/MoneyCell';
import { Panel } from '../common/Panel';
import { Tag } from '../common/Tag';
import { shownPrice } from './price-preview-shown';
import { usePricePreview } from './use-price-preview';

interface Props {
  productId: string;
  skuId: string | null;
  /**
   * The live preview of an edit (SKU dialog): the proposed markup / minimum margin / fixed price,
   * already debounced by the caller; null while the typed values are not valid. Absent: the saved
   * price.
   */
  draft?: PricePreviewDraft | null;
  /** The edit removes the saved fixed price: show the formula side (`shownPrice`). */
  clearsFixed?: boolean;
}

const NOTE = 'm-0 text-xs leading-4 font-semibold text-foreground-muted';
const ALERT =
  'm-0 flex items-center gap-2 rounded-[10px] bg-danger-soft px-3 py-2 text-xs leading-4 font-bold text-danger-text';

/**
 * The price of one SKU as the server computes it right now (cost, rate, formula price, fixed
 * price, the floor, the price in effect and its source), or with a proposed edit before it is
 * saved. The panel only shows the answer: no price is ever calculated in the browser.
 */
export function PricePreview({ productId, skuId, draft, clearsFixed = false }: Props) {
  const t = useTranslations();
  const live = draft !== undefined;
  const query = usePricePreview(productId, skuId, draft);
  const preview = query.data;
  // 503 PRICE_UNAVAILABLE: no fresh cost or rate (or a package size waiting for its cost sync).
  const unavailable = isApiError(query.error) && query.error.code === 'PRICE_UNAVAILABLE';
  let body;
  if (skuId === null) body = <p className={NOTE}>{t('admin.catalog.preview.pick')}</p>;
  else if (draft === null) body = <p className={NOTE}>{t('admin.catalog.preview.waiting')}</p>;
  else if (preview) {
    const shown = shownPrice(preview, clearsFixed);
    const fixed = shown.source === 'FIXED';
    body = (
      <>
        <KeyValues
          rows={[
            {
              key: 'cost',
              label: t('admin.catalog.preview.cost'),
              value: formatCost(preview.costCurrency, preview.costMinor),
            },
            {
              key: 'fx',
              label: t('admin.catalog.preview.rate'),
              value: preview.fxRate
                ? `${preview.fxRate.pair.replace('_', '/')} = ${preview.fxRate.rate}`
                : '—',
            },
            {
              key: 'markup',
              label: t('admin.catalog.preview.markup'),
              value: `${formatBps(preview.markupBps)}%`,
            },
            {
              key: 'minMargin',
              label: t('admin.catalog.preview.minMargin'),
              value: <MoneyCell tiyin={preview.minMarginTiyin} />,
            },
            {
              key: 'formula',
              label: t('admin.catalog.preview.formulaPrice'),
              value: <MoneyCell tiyin={preview.formulaPriceTiyin} />,
            },
            {
              key: 'fixed',
              label: t('admin.catalog.preview.fixedPrice'),
              value:
                shown.fixedPriceTiyin === null ? '—' : <MoneyCell tiyin={shown.fixedPriceTiyin} />,
            },
            {
              key: 'floor',
              label: t('admin.catalog.preview.floor'),
              value: <MoneyCell tiyin={preview.floorTiyin} />,
            },
            {
              key: 'price',
              label: t('admin.catalog.preview.price'),
              value: (
                <span className="inline-flex items-center gap-1.5">
                  <Tag tone={fixed ? 'info' : 'mute'}>
                    {t(
                      fixed
                        ? 'admin.catalog.preview.source.fixed'
                        : 'admin.catalog.preview.source.formula',
                    )}
                  </Tag>
                  {shown.priceTiyin === null ? (
                    '—'
                  ) : (
                    <MoneyCell tiyin={shown.priceTiyin} className="text-sm font-extrabold" />
                  )}
                </span>
              ),
            },
            ...(shown.marginTiyin === null
              ? []
              : [
                  {
                    key: 'margin',
                    label: t('admin.catalog.preview.margin'),
                    value: <MoneyCell tiyin={shown.marginTiyin} />,
                  },
                ]),
          ]}
        />
        {shown.belowFloor ? (
          <p role="alert" className={ALERT}>
            <TriangleAlert size={14} aria-hidden="true" className="flex-none" />
            {t('admin.catalog.preview.fixedBelowFloor')}
          </p>
        ) : shown.overTonLimit ? (
          <p role="alert" className={ALERT}>
            <TriangleAlert size={14} aria-hidden="true" className="flex-none" />
            {t('admin.catalog.preview.overTonLimit')}
          </p>
        ) : shown.tonLimitUnknown ? (
          <p className="m-0 rounded-[10px] bg-warning-soft px-3 py-2 text-xs leading-4 font-bold text-warning-text">
            {t('admin.catalog.preview.tonLimitUnknown')}
          </p>
        ) : shown.belowMinMargin ? (
          <p role="alert" className={ALERT}>
            <TriangleAlert size={14} aria-hidden="true" className="flex-none" />
            {t('admin.catalog.preview.belowMin')}
          </p>
        ) : (
          <p className="m-0 rounded-[10px] bg-success-soft px-3 py-2 text-xs leading-4 font-bold text-success-text">
            {t('admin.catalog.preview.aboveMin')}
          </p>
        )}
      </>
    );
  } else if (unavailable) {
    body = (
      <p className="m-0 rounded-[10px] bg-warning-soft px-3 py-2 text-xs leading-4 font-bold text-warning-text">
        {t('admin.catalog.preview.unavailable')}
      </p>
    );
  } else if (query.isError) {
    body = (
      <LoadError
        error={query.error}
        onRetry={() => void query.refetch()}
        retrying={query.isFetching}
      />
    );
  } else {
    body = (
      <div role="status" aria-label={t('admin.states.loading')}>
        <Skeleton className="h-40 rounded-[10px]" />
      </div>
    );
  }
  return (
    <Panel title={t(live ? 'admin.catalog.preview.live' : 'admin.catalog.preview.title')}>
      <div aria-live={live ? 'polite' : undefined} className="flex flex-col gap-3">
        {body}
      </div>
    </Panel>
  );
}
