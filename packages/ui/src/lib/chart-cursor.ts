'use client';

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';

/** The data position nearest to `fraction` (0..1 across the plot) of `count` even positions. */
export function nearestIndex(fraction: number, count: number): number {
  if (count <= 1 || !Number.isFinite(fraction)) return 0;
  const clamped = Math.min(1, Math.max(0, fraction));
  return Math.round(clamped * (count - 1));
}

/** The next position after a key press, or undefined for a key the chart does not handle. */
export function keyIndex(
  key: string,
  current: number | null,
  count: number,
): number | null | undefined {
  if (count === 0) return undefined;
  const last = count - 1;
  switch (key) {
    case 'ArrowLeft':
    case 'ArrowDown':
      return current === null ? last : Math.max(0, current - 1);
    case 'ArrowRight':
    case 'ArrowUp':
      return current === null ? last : Math.min(last, current + 1);
    case 'Home':
      return 0;
    case 'End':
      return last;
    case 'Escape':
      return null;
    default:
      return undefined;
  }
}

/**
 * The crosshair of a line / area chart (dataviz: the crosshair finds the X). The pointer snaps to
 * the nearest of `count` evenly spaced positions; the same readout follows keyboard focus (arrows,
 * Home / End, Escape hides it). `onChange` hears every move, for a linked mark elsewhere.
 */
export function useChartCursor(count: number, onChange?: (index: number | null) => void) {
  const [stored, setIndex] = useState<number | null>(null);
  // New data with fewer points keeps the cursor on the (new) last point, not past the end.
  const index = stored === null || count === 0 ? null : Math.min(stored, count - 1);
  // The latest listener, so a new function from the parent each render does not re-fire it.
  const listener = useRef(onChange);
  useEffect(() => {
    listener.current = onChange;
  });
  useEffect(() => {
    listener.current?.(index);
  }, [index]);
  const onPointerMove = useCallback(
    (event: PointerEvent<HTMLElement>) => {
      const box = event.currentTarget.getBoundingClientRect();
      if (box.width <= 0) return;
      setIndex(nearestIndex((event.clientX - box.left) / box.width, count));
    },
    [count, setIndex],
  );
  const onPointerLeave = useCallback(() => setIndex(null), [setIndex]);
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const next = keyIndex(event.key, index, count);
      if (next === undefined) return;
      event.preventDefault();
      setIndex(next);
    },
    [count, index, setIndex],
  );
  const onFocus = useCallback(() => {
    if (index === null && count > 0) setIndex(count - 1);
  }, [count, index, setIndex]);
  const onBlur = useCallback(() => setIndex(null), [setIndex]);
  return { index, setIndex, onPointerMove, onPointerLeave, onKeyDown, onFocus, onBlur };
}

/**
 * The tooltip's left edge in px inside a plot `plotWidth` wide, for a cursor at `x`: right of the
 * cursor when it fits, else left of it, else pinned to whichever side keeps it inside the plot
 * (a narrow card: the readout never hangs over the card's edge).
 */
export function tooltipLeft(x: number, plotWidth: number, tipWidth: number, gap = 10): number {
  if (x + gap + tipWidth <= plotWidth) return x + gap;
  if (x - gap - tipWidth >= 0) return x - gap - tipWidth;
  return Math.max(0, Math.min(plotWidth - tipWidth, x - tipWidth / 2));
}
