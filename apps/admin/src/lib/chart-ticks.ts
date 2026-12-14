import type { AxisTick } from '@repo/ui';

/**
 * Up to `most` x-axis positions of `count` points, evenly spread and always with both ends
 * ("01.12 … 30.12"): a 30-day chart gets 6 dates instead of 3, a 2-day one gets both days.
 */
export function tickIndexes(count: number, most = 6): number[] {
  if (count <= 0) return [];
  if (count === 1) return [0];
  const shown = Math.min(count, Math.max(2, most));
  const picks = Array.from({ length: shown }, (_, step) =>
    Math.round((step * (count - 1)) / (shown - 1)),
  );
  return [...new Set(picks)];
}

/** Ticks of `labels` (one per point) at the positions `tickIndexes` picks. */
export function axisTicks(labels: readonly string[], most = 6): AxisTick[] {
  return tickIndexes(labels.length, most).map((index) => ({ index, label: labels[index] ?? '' }));
}
