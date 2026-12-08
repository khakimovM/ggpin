'use client';

import { useSyncExternalStore } from 'react';

const noopSubscribe = () => () => undefined;

/**
 * False on the server and during the hydration pass, true on every later render, including the
 * very first render of a component that mounts after hydration (a client navigation). Lets a
 * component keep the server's markup while hydrating and behave differently afterwards.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}
