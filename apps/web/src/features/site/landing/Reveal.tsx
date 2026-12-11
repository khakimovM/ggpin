'use client';

import { DURATION, EASE, useReducedMotion } from '@repo/ui';
import { LazyMotion } from 'motion/react';
import * as m from 'motion/react-m';
import { useEffect, useRef, useState, type ReactNode } from 'react';

// Motion's lighter feature set (animation only; the marketing pages need no drag or layout), in its
// own chunk so the first paint never waits for it.
const loadFeatures = () => import('./reveal-features').then((module) => module.revealFeatures);

type Tag = 'div' | 'li' | 'article';
const TAGS = { div: m.div, li: m.li, article: m.article } as const;

const HIDDEN = { opacity: 0, y: 24 };
const SHOWN = { opacity: 1, y: 0 };

/**
 * Scroll-reveal for the landing's blocks: a block below the fold fades and rises into place when
 * it comes into view; `delay` staggers siblings. The server HTML is fully visible, so a crawler,
 * a slow connection or a failed chunk all see the content: only after hydration, and only for
 * blocks that are still below the window, is the block hidden and then revealed (nothing the
 * visitor can see ever jumps). Reduced motion shows everything at once.
 */
export function Reveal({
  as = 'div',
  className,
  delay = 0,
  children,
}: {
  as?: Tag;
  className?: string;
  /** Seconds to wait after the block is in view (stagger). */
  delay?: number;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const ref = useRef<HTMLElement | null>(null);
  const [phase, setPhase] = useState<'shown' | 'hidden' | 'in'>('shown');

  useEffect(() => {
    const node = ref.current;
    if (reduced || node === null || typeof IntersectionObserver === 'undefined') return;
    // Already on screen (or above it, after a reload that restored the scroll): leave it alone.
    if (node.getBoundingClientRect().top < window.innerHeight) return;
    setPhase('hidden');
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setPhase('in');
          observer.disconnect();
        }
      },
      { rootMargin: '0px 0px -8% 0px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [reduced]);

  const Tag = TAGS[as];
  return (
    <LazyMotion features={loadFeatures}>
      <Tag
        ref={(node: HTMLElement | null) => {
          ref.current = node;
        }}
        initial={false}
        animate={phase === 'hidden' ? HIDDEN : SHOWN}
        transition={
          phase === 'hidden'
            ? { duration: 0 }
            : { duration: DURATION.slower, ease: EASE.out, delay: phase === 'in' ? delay : 0 }
        }
        className={className}
      >
        {children}
      </Tag>
    </LazyMotion>
  );
}
