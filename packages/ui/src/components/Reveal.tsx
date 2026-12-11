'use client';

import * as m from 'motion/react-m';
import type { ReactNode } from 'react';
import { DURATION, EASE, REDUCED_FADE, useReducedMotion } from '../lib/motion';
import { useMotionReady } from '../lib/motion-ready';
import { useHydrated } from '../lib/use-hydrated';

export interface RevealProps {
  children: ReactNode;
  /** Position in the list: each item starts a little after the one before it. */
  index?: number;
  /** The element to render; a list item keeps its list semantics. Default div. */
  as?: 'div' | 'li' | 'section';
  /** Turn the entrance off (content that was already on screen). Default true. */
  animate?: boolean;
  className?: string;
}

/** Longest wait before an item starts, so a long list never feels slow (8 items x 40 ms). */
const STAGGER_STEP = 0.04;
const STAGGER_MAX_STEPS = 8;

const TAGS = { div: m.div, li: m.li, section: m.section } as const;

/**
 * Entrance of one item of a grid or list: opacity 0 → 1 and 8 px up, dur-base, ease-out, delayed
 * by its index (capped). Transform and opacity only, so nothing moves the layout. Content that is
 * part of the server HTML while hydrating is shown as it is (`initial` is off until the features
 * are in and the page has hydrated); reduced motion is the 120 ms fade alone, with no delay.
 */
export function Reveal({
  children,
  index = 0,
  as = 'div',
  animate = true,
  className,
}: RevealProps) {
  const hydrated = useHydrated();
  const reduced = useReducedMotion();
  const ready = useMotionReady();
  const Tag = TAGS[as];
  const from = reduced ? { opacity: 0 } : { opacity: 0, y: 8 };
  const to = reduced ? { opacity: 1 } : { opacity: 1, y: 0 };
  const delay = Math.min(index, STAGGER_MAX_STEPS) * STAGGER_STEP;
  return (
    <Tag
      data-reveal=""
      initial={ready && hydrated && animate ? from : false}
      animate={to}
      transition={reduced ? REDUCED_FADE : { duration: DURATION.base, ease: EASE.out, delay }}
      className={className}
    >
      {children}
    </Tag>
  );
}
