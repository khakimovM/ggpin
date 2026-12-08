'use client';

import * as m from 'motion/react-m';
import type { ReactNode } from 'react';
import { DURATION, REDUCED_FADE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { useHydrated } from '../lib/use-hydrated';

export interface FadeInProps {
  children: ReactNode;
  /**
   * Whether to fade at all: true only when this content replaces a skeleton that was on screen.
   * Content that comes straight from the cache appears as it is. Default true.
   */
  animate?: boolean;
  /** The box takes part in the parent's layout: give it the classes the content needs there. */
  className?: string;
}

/**
 * Content that replaces a skeleton fades in: opacity only, dur-fast (140 ms). Opacity does not move
 * or resize anything, so there is no layout shift. Content that is already there while the page
 * hydrates is shown as it is (the server's HTML never starts transparent); reduced motion keeps
 * the 120 ms fade, which the design allows ("fade 120ms only").
 */
export function FadeIn({ children, animate = true, className }: FadeInProps) {
  const hydrated = useHydrated();
  const reduced = useReducedMotion();
  const ready = useMotionReady();
  return (
    <m.div
      data-fade-in=""
      initial={ready && hydrated && animate ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      transition={reduced ? REDUCED_FADE : { duration: DURATION.fast }}
      className={className}
    >
      {children}
    </m.div>
  );
}
