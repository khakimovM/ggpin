'use client';

import { type TargetAndTransition, type Transition } from 'motion/react';
import * as m from 'motion/react-m';
import { useEffect, useState, type ReactNode } from 'react';
import { cn } from '../lib/cn';
import { FixedSlotContext } from '../lib/fixed-slot';
import { DURATION, EASE, REDUCED_FADE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { useHydrated } from '../lib/use-hydrated';

export interface PageTransitionProps {
  children: ReactNode;
  /** Classes of the outer box (it sits in the parent's layout, e.g. `flex flex-1 flex-col`). */
  className?: string;
  /** Classes of the moving box inside it. */
  contentClassName?: string;
}

// Set after the first PageTransition of this page load has mounted. Only a page that is part of
// the server HTML (it mounts while hydrating) skips the enter: its HTML must not start at opacity
// 0 (LCP). A page that mounts after hydration (behind the session gate right after sign-in, or on
// a navigation inside the app, Telegram's BackButton included) plays the enter animation: it has
// no server HTML to protect, and it is the visitor's first look at the store.
let landed = false;

/** Test hook: makes the next mount count as the landing one again. */
export function resetPageTransitionForTests(): void {
  landed = false;
}

const ENTER: Transition = { duration: DURATION.base, ease: EASE.out };
const SHOWN: TargetAndTransition = { opacity: 1, x: 0 };
const SHOWN_REDUCED: TargetAndTransition = { opacity: 1 };

/**
 * The page "in" of the design system's Patterns & springs: x 16 → 0 with a fade, dur-base,
 * ease-out. Enter only; the old page is not kept for an exit. Under reduced motion (OS setting or
 * the profile's data-reduced) it is the 120 ms fade alone, with no transform at all.
 *
 * The outer box clips the 16 px shift sideways with overflow-x: clip, which unlike hidden does not
 * make a scroll container, so sticky children keep working. overflow-x: hidden is NOT a fallback:
 * it would break those sticky panels. Accepted risk: browsers without `clip` (iOS Safari < 16)
 * may show 16 px of sideways overflow for the 220 ms of the enter.
 *
 * While the inner box moves it is the containing block of position: fixed children, so fixed bars
 * render through FixedLayer into the slot after it. Nothing here takes focus, blocks pointer
 * events or touches aria-live regions.
 */
export function PageTransition({ children, className, contentClassName }: PageTransitionProps) {
  const reduced = useReducedMotion();
  const ready = useMotionReady();
  // Decided once per mount: a re-render (or the reduced switch flipping) never replays it.
  const hydrated = useHydrated();
  const [enter] = useState(() => landed || hydrated);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    landed = true;
  }, []);

  const from = reduced ? { opacity: 0 } : { opacity: 0, x: 16 };
  return (
    <div className={cn('overflow-x-clip', className)}>
      <FixedSlotContext.Provider value={slot}>
        <m.div
          data-page-transition=""
          initial={enter && ready ? from : false}
          animate={reduced ? SHOWN_REDUCED : SHOWN}
          transition={reduced ? REDUCED_FADE : ENTER}
          className={contentClassName}
        >
          {children}
        </m.div>
      </FixedSlotContext.Provider>
      <div data-fixed-slot="" ref={setSlot} />
    </div>
  );
}
