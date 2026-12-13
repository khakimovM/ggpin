'use client';

import { useReducedMotion } from '@repo/ui';
import { useRef, type ReactNode } from 'react';
import { useRevealPhase } from './use-reveal-phase';

export interface RevealGroupProps {
  /** The element of the group; a list keeps its list semantics (its items are the children). */
  as?: 'div' | 'ul' | 'ol';
  className?: string;
  /** Extra attributes the caller's tests or styles read (e.g. `data-state`). */
  dataState?: string;
  children: ReactNode;
}

/**
 * Scroll-reveal of a group: when the group comes into view its direct children rise and fade in
 * one after another (globals.css `[data-reveal-group]`, 60 ms apart, capped at the 8th). Pure CSS
 * on top of one observer, so the children stay server components and the server HTML is drawn
 * as it is (the attribute is `shown` until hydration decides the group is below the window).
 * Reduced motion keeps it shown.
 */
export function RevealGroup({ as = 'div', className, dataState, children }: RevealGroupProps) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLElement | null>(null);
  const phase = useRevealPhase(ref, reduced);
  const Tag = as;
  return (
    <Tag
      ref={(node: HTMLElement | null) => {
        ref.current = node;
      }}
      data-reveal-group={phase}
      data-state={dataState}
      className={className}
    >
      {children}
    </Tag>
  );
}
