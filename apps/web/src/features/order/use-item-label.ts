'use client';

import type { OrderDto } from '@repo/shared';
import { useTranslations } from 'next-intl';
import { useCallback } from 'react';

export type OrderItem = Pick<OrderDto, 'productSlug' | 'productName' | 'quantity' | 'skuLabel'>;

export interface ItemLabel {
  /** What was delivered, for the hero sentence: "500 ⭐", "660 UC". */
  short: string;
  /** The title of a history row: "500 ⭐", "PUBG Mobile · 660 UC". */
  row: string;
  /** The title of the phone's product card: "Telegram Stars" (the hero has the amount). */
  card: string;
  /** "Telegram Stars · 500 ⭐", "PUBG Mobile · 660 UC": the web side panel. */
  full: string;
}

/** "5 532 olmos" on a narrow row must not wrap after the 5: no line break after a digit. */
const keepNumber = (label: string): string => label.replace(/(\d)\s/g, '$1\u00a0');

/**
 * What an order is for, in words. The two Telegram products have their own phrasing, made from the
 * quantity; it wins over `skuLabel`, whose "100 ⭐" or "3 oylik" would only repeat it or say less.
 * Any other product is named by its catalog name and its pack's name. Without the pack's name (the
 * API does not send it yet, D-107) the catalog name stands alone: a bare "660" has no unit, and a
 * weekly pass has quantity 1.
 */
export function useItemLabel(): (item: OrderItem) => ItemLabel {
  const t = useTranslations('store.order.item');
  return useCallback(
    ({ productSlug, productName, quantity, skuLabel }) => {
      const own =
        productSlug === 'telegram-stars'
          ? t('stars', { count: quantity })
          : productSlug === 'telegram-premium'
            ? t('premium', { count: quantity })
            : null;
      if (own !== null) {
        return { short: own, row: own, card: productName, full: `${productName} · ${own}` };
      }
      const pack = skuLabel ? keepNumber(skuLabel) : null;
      const full = pack === null ? productName : `${productName} · ${pack}`;
      return { short: pack ?? productName, row: full, card: full, full };
    },
    [t],
  );
}
