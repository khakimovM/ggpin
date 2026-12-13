'use client';

import { useState } from 'react';
import { useHydrated } from './use-hydrated';

/** The class that brings a screen's blocks in one after another (globals.css `.gg-stagger`). */
export const ENTRANCE_CLASS = 'gg-stagger';

/**
 * The entrance class for a screen's column, or undefined. Only a screen that mounts in the browser
 * (after a sign-in gate or a skeleton, on a move between screens) gets it: a screen in the server
 * HTML is shown as it is, never transparent (LCP). Decided once, at the first render, so the
 * re-render that follows hydration does not replay it. Reduced motion is honoured in the CSS.
 */
export function useEntranceClass(): string | undefined {
  const hydrated = useHydrated();
  const [entrance] = useState(hydrated);
  return entrance ? ENTRANCE_CLASS : undefined;
}
