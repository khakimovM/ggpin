'use client';

import { fragmentProductKind, type CatalogProductDetail } from '@repo/shared';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';
import { haptics } from '../../telegram/haptics';
import { CustomQty } from './CustomQty';
import { SkuGrid } from './SkuGrid';
import { SkuTabs } from './SkuTabs';
import { layoutOf } from './selection';
import { groupOf, tabsOf } from './sku-groups';

export interface PackageSectionProps {
  variant: 'tg' | 'web';
  product: CatalogProductDetail;
  selectedSku: string | null;
  customQty: string;
  onSelectSku: (skuId: string) => void;
  onQtyChange: (value: string) => void;
}

/**
 * "Miqdor" for a free quantity, "Muddat" for Premium's terms, "Paketni tanlang" for any other
 * packages, with tabs when the catalog groups them.
 */
export function PackageSection({
  variant,
  product,
  selectedSku,
  customQty,
  onSelectSku,
  onQtyChange,
}: PackageSectionProps) {
  const t = useTranslations('store.product');
  const tabs = useMemo(() => tabsOf(product), [product]); // stable for the memoised SkuTabs
  const [pickedTab, setPickedTab] = useState<string | null>(null);
  const selected = product.skus.find((sku) => sku.id === selectedSku);
  // A group that left the catalog since it was picked is no choice.
  const wanted = pickedTab ?? (selected === undefined ? null : groupOf(selected));
  const tab = wanted !== null && tabs.includes(wanted) ? wanted : (tabs[0] ?? null);

  if (layoutOf(product) === 'quantity') {
    const { minQty, maxQty } = product;
    if (minQty === null || maxQty === null) return null;
    return (
      <section
        aria-labelledby="package-title"
        className="flex flex-col gap-3 rounded-[24px] border border-border bg-card p-4"
      >
        <h2 id="package-title" className="m-0 text-[17px] leading-[22px] font-extrabold">
          {t('qty.title')}
        </h2>
        <CustomQty
          product={product}
          value={customQty}
          onValueChange={onQtyChange}
          min={minQty}
          max={maxQty}
        />
      </section>
    );
  }

  // A Telegram product is laid out as a list; only Premium's SKUs are terms in months ("Muddat",
  // the per-month line, the ribbon). Stars packages without a free quantity are not.
  const list = product.deliveryType === 'TG_USERNAME';
  const terms = fragmentProductKind(product.slug) === 'PREMIUM';
  const visible = tab === null ? product.skus : product.skus.filter((sku) => groupOf(sku) === tab);
  const title = terms ? t('sku.plans') : t('sku.title');
  const heading = (
    <h2 id="package-title" className="m-0 text-[17px] leading-[22px] font-extrabold">
      {title}
    </h2>
  );
  const web = variant === 'web';
  const switcher =
    tabs.length > 1 && tab !== null ? (
      <SkuTabs
        tabs={tabs}
        value={tab}
        onValueChange={setPickedTab}
        ariaLabel={t('sku.tabs')}
        size={web ? 'sm' : 'md'}
      />
    ) : null;
  return (
    <section
      aria-labelledby="package-title"
      className="flex flex-col gap-3 rounded-[24px] border border-border bg-card p-4"
    >
      {web && switcher !== null ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {heading}
          {switcher}
        </div>
      ) : (
        <>
          {heading}
          {switcher}
        </>
      )}
      <SkuGrid
        skus={visible}
        selected={selectedSku}
        ariaLabel={title}
        layout={list ? 'list' : 'grid'}
        dense={web}
        perMonth={terms}
        onSelect={(skuId) => {
          haptics.selection();
          onSelectSku(skuId);
        }}
      />
    </section>
  );
}
