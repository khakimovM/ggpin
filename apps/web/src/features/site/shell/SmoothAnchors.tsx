'use client';

import { useReducedMotion } from '@repo/ui';
import { useEffect, useRef } from 'react';
import { anchorTargetOf, scrollToAnchor } from './smooth-anchor';

/**
 * One listener for every in-page anchor of the marketing pages (the header, the mobile menu, a
 * link in a text): it runs in the capture phase, before next/link, and takes only a click on a
 * link to a section of this very page (see anchorTargetOf); next/link then leaves the click
 * alone (it skips a prevented event). The scroll waits one frame, so that the mobile menu the
 * same click closes is gone first. Draws nothing; without JavaScript the browser jumps as before.
 */
export function SmoothAnchors() {
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  useEffect(() => {
    reducedRef.current = reduced;
  }, [reduced]);

  useEffect(() => {
    let frame = 0;
    const onClick = (event: MouseEvent) => {
      const target = anchorTargetOf(event);
      if (target === null) return;
      event.preventDefault();
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => scrollToAnchor(target, reducedRef.current));
    };
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('click', onClick, true);
      cancelAnimationFrame(frame);
    };
  }, []);

  return null;
}
