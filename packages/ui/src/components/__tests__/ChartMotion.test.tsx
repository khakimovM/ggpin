import { render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockMatchMedia } from '../../../test/match-media';
import { MotionFeatures } from '../../../test/motion-features';
import { AreaChart } from '../AreaChart';
import { BarChart } from '../BarChart';
import { DonutChart } from '../DonutChart';

const chart = (
  <AreaChart label="A" series={[{ id: 'a', ratios: [0, 1], tone: 1 }]} yLabels={['1', '0']} />
);
const bars = (
  <BarChart label="B" rows={[{ id: 'h', label: 'HUMO', value: '1', ratio: 0.5, tone: 1 }]} />
);

const clipWidth = (root: HTMLElement) =>
  parseFloat(root.querySelector('clipPath rect')?.getAttribute('width') ?? 'NaN');

describe('chart entry motion', () => {
  it('shows the whole line at once without the motion features (nothing waits hidden)', () => {
    const { container } = render(chart);
    expect(clipWidth(container)).toBe(600);
  });

  it('reveals the line from the left with the features in', () => {
    const { container } = render(chart, { wrapper: MotionFeatures });
    expect(clipWidth(container)).toBe(0);
  });

  it('does not animate under reduced motion', () => {
    mockMatchMedia((query) => query.includes('reduce'));
    const { container } = render(chart, { wrapper: MotionFeatures });
    expect(clipWidth(container)).toBe(600);
    const { container: barBox } = render(bars, { wrapper: MotionFeatures });
    expect(barBox.querySelector('.bg-chart-1')).toHaveStyle({ width: '50%' });
  });

  it('grows the bars from zero with the features in', () => {
    const { container } = render(bars, { wrapper: MotionFeatures });
    expect(container.querySelector('.bg-chart-1')).toHaveStyle({ width: '0%' });
  });

  it('under reduced motion a bar update jumps to its new width (no 320 ms tween)', async () => {
    mockMatchMedia((query) => query.includes('reduce'));
    const bar = (ratio: number) => (
      <BarChart label="B" rows={[{ id: 'h', label: 'HUMO', value: '1', ratio, tone: 1 }]} />
    );
    const { container, rerender } = render(bar(0.5), { wrapper: MotionFeatures });
    rerender(bar(0.8));
    // A 320 ms tween could not reach 80 % within 150 ms; a zero-length one is there at once.
    const settled = { timeout: 150, interval: 10 };
    await waitFor(
      () => expect(container.querySelector('.bg-chart-1')).toHaveStyle({ width: '80%' }),
      settled,
    );
  });

  it('under reduced motion a donut update jumps to its new arc', async () => {
    mockMatchMedia((query) => query.includes('reduce'));
    const settled = { timeout: 150, interval: 10 };
    const donut = (ratio: number) => (
      <DonutChart
        label="D"
        total="1"
        totalCaption="x"
        slices={[{ id: 'a', label: 'A', ratio, share: '', tone: 2 }]}
      />
    );
    const ring = render(donut(0.25), { wrapper: MotionFeatures });
    ring.rerender(donut(0.5));
    await waitFor(() => {
      const arc = ring.container.querySelector('circle.stroke-chart-2');
      const dash = parseFloat(arc?.getAttribute('stroke-dasharray') ?? 'NaN');
      expect(dash).toBeCloseTo(0.5 * 2 * Math.PI * 60, 0);
    }, settled);
  });
});
