import { render } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { mockMatchMedia } from '../../../test/match-media';
import { MotionFeatures } from '../../../test/motion-features';

// The timing of an animation is not in the DOM, so these tests replace the `m` elements with plain
// ones that record the props Reveal and DataTable hand to Motion.
interface Seen {
  initial: unknown;
  animate: unknown;
  transition: { delay?: number; duration?: number } | undefined;
}
const seen = vi.hoisted((): Seen[] => []);

vi.mock('motion/react-m', () => {
  const make = (tag: string) => (props: Record<string, unknown> & { children?: ReactNode }) => {
    const { initial, animate, transition, children, ...rest } = props;
    seen.push({ initial, animate, transition } as Seen);
    return createElement(tag, rest, children);
  };
  return { div: make('div'), li: make('li'), section: make('section'), tr: make('tr') };
});

const { Reveal } = await import('../Reveal');
const { DataTable } = await import('../DataTable');

describe('Reveal timing', () => {
  it('delays an item by its index, 40 ms a step, capped at 8 steps', () => {
    seen.length = 0;
    for (const index of [0, 1, 3, 8, 9, 40]) {
      render(<Reveal index={index}>x</Reveal>, { wrapper: MotionFeatures });
    }
    const delays = seen.map((entry) => entry.transition?.delay);
    expect(delays[0]).toBe(0);
    expect(delays[1]).toBeCloseTo(0.04);
    expect(delays[2]).toBeCloseTo(0.12);
    expect(delays[3]).toBeCloseTo(0.32);
    expect(delays[4]).toBeCloseTo(0.32);
    expect(delays[5]).toBeCloseTo(0.32);
  });

  it('reduced motion: the 120 ms fade with no delay at any index', () => {
    mockMatchMedia((query) => query.includes('prefers-reduced-motion'));
    seen.length = 0;
    render(<Reveal index={5}>x</Reveal>, { wrapper: MotionFeatures });
    const last = seen[seen.length - 1];
    expect(last?.transition).toEqual({ duration: 0.12 });
    expect(last?.initial).toEqual({ opacity: 0 });
    expect(last?.animate).toEqual({ opacity: 1 });
  });
});

describe('DataTable row fade', () => {
  interface Row {
    id: string;
  }
  const rows: Row[] = Array.from({ length: 12 }, (_, index) => ({ id: `r${index}` }));
  const draw = (wrapper?: typeof MotionFeatures) => {
    seen.length = 0;
    render(
      <DataTable
        label="Ro‘yxat"
        columns={[{ id: 'id', header: 'ID', cell: (row: Row) => row.id }]}
        rows={rows}
        rowKey={(row) => row.id}
        state="data"
        loadingLabel="Yuklanmoqda"
        empty={null}
        error={null}
      />,
      wrapper ? { wrapper } : undefined,
    );
    return seen.slice(-rows.length);
  };

  it('rows have no initial (visible) when motion is not ready', () => {
    for (const entry of draw()) expect(entry.initial).toBe(false);
  });

  it('rows have no initial under reduced motion even when ready', () => {
    mockMatchMedia((query) => query.includes('prefers-reduced-motion'));
    for (const entry of draw(MotionFeatures)) expect(entry.initial).toBe(false);
  });

  it('ready and not reduced: rows start at opacity 0, staggered 20 ms, capped at 8 steps', () => {
    const entries = draw(MotionFeatures);
    for (const entry of entries) expect(entry.initial).toEqual({ opacity: 0 });
    const delays = entries.map((entry) => entry.transition?.delay ?? -1);
    expect(delays[0]).toBe(0);
    expect(delays[1]).toBeCloseTo(0.02);
    expect(delays[8]).toBeCloseTo(0.16);
    expect(delays[9]).toBeCloseTo(0.16);
    expect(delays[11]).toBeCloseTo(0.16);
  });
});
