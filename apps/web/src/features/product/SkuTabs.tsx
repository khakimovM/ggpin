'use client';

import { SegmentedControl } from '@repo/ui';
import { useTranslations } from 'next-intl';
import { memo } from 'react';
import { tabText } from './sku-groups';

export interface SkuTabsProps {
  /** Groups in display order, as the catalog names them (i18n keys, see sku-groups.ts). */
  tabs: readonly string[];
  value: string;
  onValueChange: (tab: string) => void;
  ariaLabel: string;
  /** `sm`: the web panel's small switch beside the heading. `md`: the Mini App's full-width one. */
  size: 'sm' | 'md';
}

/**
 * Memoised for its motion: the selected thumb animates from where it was to where it is on every
 * re-render, so when the recipient form above grows or shrinks it would fly in from the old place.
 */
export const SkuTabs = memo(function SkuTabs({
  tabs,
  value,
  onValueChange,
  ariaLabel,
  size,
}: SkuTabsProps) {
  const t = useTranslations('store.product.tabs');
  return (
    <SegmentedControl
      variant="neutral"
      size={size}
      ariaLabel={ariaLabel}
      value={value}
      onValueChange={onValueChange}
      options={tabs.map((tab) => {
        const name = tabText(tab);
        return { value: tab, label: name.key === undefined ? name.text : t(name.key) };
      })}
    />
  );
});
