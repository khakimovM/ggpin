import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockMatchMedia } from '../../../test/match-media';
import { MotionFeatures } from '../../../test/motion-features';
import { AreaChart } from '../AreaChart';
import { BarChart } from '../BarChart';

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
});
