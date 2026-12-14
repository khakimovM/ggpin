import { describe, expect, it } from 'vitest';
import { countAxis, niceCountTop, ordersCountChart } from '../orders-count-model';

const NNBSP = '\u202f';
const tip = { created: 'Buyurtmalar', delivered: 'Yetkazildi', count: (n: number) => `${n} ta` };
const row = (day: string, ordersCount: number, deliveredCount: number) => ({
  day,
  revenueTiyin: '0',
  profitTiyin: '0',
  ordersCount,
  deliveredCount,
});

describe('orders count chart', () => {
  it('rounds the axis top up to an even number: small counts by 2, larger to 1 / 2 / 5 x 10^n', () => {
    expect([0, 1, 2, 3, 7, 10, 11, 13, 41, 100, 101, 600].map(niceCountTop)).toEqual([
      2, 2, 2, 4, 8, 10, 20, 20, 50, 100, 200, 1000,
    ]);
    expect(countAxis(2000)).toEqual([`2${NNBSP}000`, `1${NNBSP}000`, '0']);
  });

  it('draws created and delivered as ratios of the top, with a readout per day', () => {
    const chart = ordersCountChart([row('2026-11-15', 8, 6), row('2026-11-16', 3, 3)], tip);
    expect(chart.top).toBe(8);
    expect(chart.series.map((s) => s.ratios)).toEqual([
      [1, 0.375],
      [0.75, 0.375],
    ]);
    expect(chart.xTicks).toEqual([
      { index: 0, label: '15.11' },
      { index: 1, label: '16.11' },
    ]);
    expect(chart.points[0]).toEqual({
      title: '15.11.2026',
      rows: [
        { id: 'created', label: 'Buyurtmalar', value: '8 ta', tone: 4 },
        { id: 'delivered', label: 'Yetkazildi', value: '6 ta', tone: 2 },
      ],
    });
  });

  it('an empty period draws flat lines, never a division by zero', () => {
    const chart = ordersCountChart([row('2026-11-15', 0, 0), row('2026-11-16', 0, 0)], tip);
    expect(chart.top).toBe(2);
    expect(chart.series[0]?.ratios).toEqual([0, 0]);
  });
});
