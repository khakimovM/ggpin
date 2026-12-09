'use client';

import { useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { FixedSlotContext } from '../lib/fixed-slot';
import { useHydrated } from '../lib/use-hydrated';

export interface FixedLayerProps {
  children: ReactNode;
}

/**
 * Renders a position: fixed bar (tab bar, pinned buy bar) outside the moving box of a page that is
 * entering (PageTransition): a transformed ancestor would become the bar's containing block, and
 * the bar would slide with the page or drop below the fold for the length of the animation.
 *
 * Inside a PageTransition the bar goes to its slot, right after the page and before the footer, so
 * the reading and Tab order do not change. Without one it goes to the end of <body>. While the page
 * hydrates the bar stays where the server put it, so the markup matches.
 */
export function FixedLayer({ children }: FixedLayerProps) {
  const hydrated = useHydrated();
  const slot = useContext(FixedSlotContext);
  if (!hydrated) return children;
  if (slot === null) return null; // the slot mounts in the same commit; the bar follows before paint
  return createPortal(children, slot ?? document.body);
}
