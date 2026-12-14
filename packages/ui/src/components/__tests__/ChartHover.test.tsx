import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { keyIndex, nearestIndex, tooltipLeft } from '../../lib/chart-cursor';
import { AreaChart } from '../AreaChart';
import { BarChart } from '../BarChart';
import { pointText, type ChartPoint } from '../ChartTooltip';
import { DonutChart } from '../DonutChart';

const point = (day: string, revenue: string): ChartPoint => ({
  title: day,
  rows: [
    { id: 'revenue', label: 'Aylanma', value: `${revenue} so‘m`, tone: 1 },
    { id: 'profit', label: 'Foyda', value: '10 so‘m', tone: 3 },
  ],
});

const POINTS = [point('01.12', '100'), point('02.12', '200'), point('03.12', '300')];

function area(onActiveChange?: (index: number | null) => void) {
  return render(
    <AreaChart
      label="Aylanma va foyda"
      series={[
        { id: 'revenue', ratios: [0.2, 0.5, 1], tone: 1 },
        { id: 'profit', ratios: [0.1, 0.2, 0.3], tone: 3 },
      ]}
      yLabels={['300', '150', '0']}
      xTicks={[
        { index: 0, label: '01.12' },
        { index: 2, label: '03.12' },
      ]}
      points={POINTS}
      onActiveChange={onActiveChange}
    />,
  );
}

describe('chart cursor maths', () => {
  it('snaps a pointer fraction to the nearest position', () => {
    expect(nearestIndex(0, 3)).toBe(0);
    expect(nearestIndex(0.24, 3)).toBe(0);
    expect(nearestIndex(0.26, 3)).toBe(1);
    expect(nearestIndex(1.4, 3)).toBe(2);
    expect(nearestIndex(-1, 3)).toBe(0);
    expect(nearestIndex(Number.NaN, 3)).toBe(0);
    expect(nearestIndex(0.9, 1)).toBe(0);
  });

  it('moves with the arrows, jumps with Home / End, hides on Escape', () => {
    expect(keyIndex('ArrowLeft', null, 5)).toBe(4);
    expect(keyIndex('ArrowLeft', 0, 5)).toBe(0);
    expect(keyIndex('ArrowRight', 3, 5)).toBe(4);
    expect(keyIndex('ArrowRight', 4, 5)).toBe(4);
    expect(keyIndex('Home', 3, 5)).toBe(0);
    expect(keyIndex('End', 0, 5)).toBe(4);
    expect(keyIndex('Escape', 2, 5)).toBeNull();
    expect(keyIndex('a', 2, 5)).toBeUndefined();
    expect(keyIndex('ArrowLeft', null, 0)).toBeUndefined();
  });

  it('keeps the tooltip inside the plot: right of the cursor, else left, else pinned', () => {
    expect(tooltipLeft(100, 1000, 180)).toBe(110);
    expect(tooltipLeft(900, 1000, 180)).toBe(710);
    // A 280 px plot (narrow card), cursor in the middle: neither side fits, so it is clamped.
    expect(tooltipLeft(140, 280, 180)).toBe(50);
    expect(tooltipLeft(5, 280, 180)).toBe(15);
    expect(tooltipLeft(275, 280, 180)).toBe(85);
    // Wider than the plot: from the left edge.
    expect(tooltipLeft(50, 120, 180)).toBe(0);
  });

  it('reads a point as one sentence', () => {
    expect(pointText(POINTS[0] ?? point('', ''))).toBe('01.12 — Aylanma: 100 so‘m, Foyda: 10 so‘m');
    expect(pointText({ title: 'x', rows: [] })).toBe('x');
  });
});

describe('AreaChart hover layer', () => {
  it('has no hover layer without points', () => {
    const { container } = render(
      <AreaChart label="A" series={[{ id: 'a', ratios: [0, 1], tone: 1 }]} yLabels={['1', '0']} />,
    );
    expect(container.querySelector('[data-chart-hover]')).toBeNull();
  });

  it('shows the crosshair and every series of the nearest day under the pointer', () => {
    const changes = vi.fn();
    const { container } = area(changes);
    const layer = screen.getByRole('group', { name: 'Aylanma va foyda' });
    layer.getBoundingClientRect = () =>
      ({ left: 100, width: 200, top: 0, height: 180, right: 300, bottom: 180 }) as DOMRect;
    fireEvent.pointerMove(layer, { clientX: 205 });
    const tip = container.querySelector('[data-chart-tooltip]');
    expect(tip).toHaveTextContent('02.12');
    expect(tip).toHaveTextContent('200 so‘m');
    expect(tip).toHaveTextContent('Foyda');
    expect(container.querySelector('[data-chart-crosshair]')).toHaveStyle({ left: '50%' });
    expect(changes).toHaveBeenLastCalledWith(1);
    fireEvent.pointerLeave(layer);
    expect(container.querySelector('[data-chart-tooltip]')).toBeNull();
    expect(changes).toHaveBeenLastCalledWith(null);
  });

  it('gives the same readout on keyboard focus and announces it', () => {
    const { container } = area();
    const layer = screen.getByRole('group', { name: 'Aylanma va foyda' });
    fireEvent.focus(layer);
    expect(screen.getByRole('status')).toHaveTextContent('03.12 — Aylanma: 300 so‘m');
    fireEvent.keyDown(layer, { key: 'ArrowLeft' });
    expect(container.querySelector('[data-chart-tooltip]')).toHaveTextContent('02.12');
    fireEvent.keyDown(layer, { key: 'Home' });
    expect(container.querySelector('[data-chart-tooltip]')).toHaveTextContent('01.12');
    fireEvent.keyDown(layer, { key: 'Escape' });
    expect(container.querySelector('[data-chart-tooltip]')).toBeNull();
  });

  it('places the tooltip by the measured plot width (no overflow on a narrow card)', () => {
    const plot = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(280);
    const box = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(180);
    try {
      const { container } = area();
      fireEvent.focus(screen.getByRole('group', { name: 'Aylanma va foyda' }));
      fireEvent.keyDown(screen.getByRole('group', { name: 'Aylanma va foyda' }), {
        key: 'ArrowLeft',
      });
      // The middle day of three: cursor at 140 px of 280.
      expect(container.querySelector('[data-chart-tooltip]')).toHaveStyle({ left: '50px' });
    } finally {
      plot.mockRestore();
      box.mockRestore();
    }
  });

  it('pins x ticks to their positions and keeps the end texts inside', () => {
    const { getByText } = area();
    expect(getByText('01.12', { selector: 'span.absolute' })).toHaveStyle({ left: '0%' });
    expect(getByText('03.12', { selector: 'span.absolute' })).toHaveStyle({ left: '100%' });
  });

  it('draws a guide per axis text', () => {
    const { container } = render(
      <AreaChart
        label="A"
        series={[{ id: 'a', ratios: [0, 1], tone: 1 }]}
        yLabels={['4', '3', '2', '1', '0']}
      />,
    );
    expect(container.querySelectorAll('line')).toHaveLength(5);
  });
});

describe('BarChart and DonutChart readouts', () => {
  const tip: ChartPoint = {
    title: 'HUMO',
    rows: [{ id: 'n', label: 'To‘ldirishlar', value: '12 ta', tone: 1 }],
  };

  it('shows a bar readout on hover and on focus', () => {
    const { container } = render(
      <BarChart
        label="Bank"
        rows={[{ id: 'h', label: 'HUMO', value: '1 so‘m', ratio: 1, tone: 1, point: tip }]}
      />,
    );
    const row = screen.getByRole('listitem');
    expect(row).toHaveAttribute('tabindex', '0');
    fireEvent.pointerEnter(row);
    expect(container.querySelector('[data-chart-tooltip]')).toHaveTextContent('12 ta');
    fireEvent.pointerLeave(row);
    expect(container.querySelector('[data-chart-tooltip]')).toBeNull();
    fireEvent.focus(row);
    expect(screen.getByRole('status')).toHaveTextContent('HUMO — To‘ldirishlar: 12 ta');
  });

  it('lifts a slice, shows its share in the hole and its readout', () => {
    const { container } = render(
      <DonutChart
        label="Ulush"
        total="3"
        totalCaption="buyurtma"
        slices={[
          { id: 'a', label: 'Stars', ratio: 0.66, share: '66%', tone: 2, point: tip },
          { id: 'b', label: 'Premium', ratio: 0.34, share: '34%', tone: 1 },
        ]}
      />,
    );
    const [stars, premium] = screen.getAllByRole('listitem');
    expect(premium).not.toHaveAttribute('tabindex');
    fireEvent.focus(stars as HTMLElement);
    expect(container.querySelector('[data-chart-tooltip]')).toHaveTextContent('HUMO');
    expect(screen.getByText('66%', { selector: 'span.text-lg' })).toBeInTheDocument();
    expect(premium).toHaveClass('opacity-50');
    fireEvent.keyDown(stars as HTMLElement, { key: 'Escape' });
    expect(container.querySelector('[data-chart-tooltip]')).toBeNull();
  });
});
