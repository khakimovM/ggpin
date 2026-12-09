'use client';

import type { OrderDetail } from '@repo/shared';
import { useEffect, useRef, useState } from 'react';
import { haptics } from '../../telegram/haptics';
import { getWebApp } from '../../telegram/webapp';

/**
 * Whether this order's "delivered" haptic has not been played in this tab yet; claims it. The flag
 * is `ggpin:haptic:<orderId>` in sessionStorage, like the confetti's (claimBurst): it holds no money
 * or personal data. Blocked storage (private mode): the haptic plays once per mount.
 */
export function claimDeliveredHaptic(orderId: string): boolean {
  const key = `ggpin:haptic:${orderId}`;
  try {
    if (window.sessionStorage.getItem(key) !== null) return false;
    window.sessionStorage.setItem(key, '1');
  } catch {
    // blocked storage: play once anyway
  }
  return true;
}

/** The part of the order query the haptic looks at. */
export interface WatchedOrder {
  data: OrderDetail | undefined;
  isPlaceholderData: boolean;
  /**
   * When the server's answer arrived (TanStack Query `dataUpdatedAt`, ms), read only inside the
   * effect: reading `query.dataUpdatedAt` during render would subscribe the screen to it, and every
   * 2 s poll would re-render the order page even when nothing changed.
   */
  readUpdatedAt: () => number;
}

/**
 * Motion table "Success moment": `HapticFeedback.notificationOccurred('success')` when the order
 * turns DELIVERED while the screen is watching it, once per order. Silent when:
 *  - the first status this screen sees is already DELIVERED (opening or reloading the order);
 *  - the data is a placeholder or was fetched before this screen mounted (cache);
 *  - the page runs outside Telegram (nothing happens, not even the storage flag).
 */
export function useDeliveredHaptic({ data, isPlaceholderData, readUpdatedAt }: WatchedOrder): void {
  const [mountedAt] = useState(() => Date.now());
  const seen = useRef<{ id: string; status: OrderDetail['status'] } | null>(null);
  const id = data?.id;
  const status = data?.status;
  // The latest reader, without making the effect depend on a new function every render.
  const reader = useRef(readUpdatedAt);
  useEffect(() => {
    reader.current = readUpdatedAt;
  });
  useEffect(() => {
    if (id === undefined || status === undefined) return;
    const previous = seen.current;
    seen.current = { id, status };
    if (previous === null || previous.id !== id) return;
    if (previous.status === 'DELIVERED' || status !== 'DELIVERED' || isPlaceholderData) return;
    if (reader.current() <= mountedAt) return; // fetched before this screen: the cache
    if (getWebApp() === null) return;
    if (claimDeliveredHaptic(id)) haptics.success();
  }, [id, status, isPlaceholderData, mountedAt]);
}
