'use client';

import { useEffect, useState, type RefObject } from 'react';

/**
 * shown: as the server drew it (the start, and for good under reduced motion or without
 * IntersectionObserver). hidden: below the window after hydration, waiting to come into view.
 * in: it came into view, the entrance plays.
 */
export type RevealPhase = 'shown' | 'hidden' | 'in';

/**
 * The scroll-reveal state of one landing block. A block that is already on screen (or above it,
 * after a reload that restored the scroll) is left alone, so nothing the visitor can see ever
 * jumps; only a block still below the window is hidden after hydration and revealed when it
 * enters the bottom 92 % of the window.
 */
export function useRevealPhase(ref: RefObject<HTMLElement | null>, reduced: boolean): RevealPhase {
  const [phase, setPhase] = useState<RevealPhase>('shown');

  useEffect(() => {
    const node = ref.current;
    if (reduced || node === null || typeof IntersectionObserver === 'undefined') return;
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
  }, [ref, reduced]);

  // The setting can change while a block waits (the profile switch, the OS): show it at once.
  return reduced ? 'shown' : phase;
}
