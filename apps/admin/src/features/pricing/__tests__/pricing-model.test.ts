import { ADMIN_SETTING_KEYS } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import { niceRateStep, rateChart, rateTick } from '../fx-chart-model';
import { SETTING_GROUPS, scaledRate } from '../pricing-model';

describe('pricing screen model', () => {
  it('places every setting key in exactly one card', () => {
    const placed = SETTING_GROUPS.flatMap((group) => group.keys);
    expect([...placed].sort()).toEqual([...ADMIN_SETTING_KEYS].sort());
  });

  it('reads decimal rates as integers, never floats', () => {
    expect(scaledRate('12655.5')).toBe(12_655_500_000n);
    expect(scaledRate('3.41')).toBe(3_410_000n);
    expect(scaledRate('0.1234567891')).toBe(123_456n);
  });

  const row = (rate: string, createdAt: string) => ({
    id: rate.replace('.', ''),
    pair: 'USDT_UZS' as const,
    rate,
    source: 's',
    createdAt,
  });

  const text = { rate: 'Kurs', source: 'Manba' };

  it('steps the axis by 1 / 2 / 5 x 10^n millionths', () => {
    expect([0n, 1n, 3n, 7n, 11n, 2_400n, 5_000n, 60_000n].map(niceRateStep)).toEqual([
      1n,
      1n,
      5n,
      10n,
      20n,
      5_000n,
      5_000n,
      100_000n,
    ]);
  });

  it('writes a tick with the fraction digits its step needs', () => {
    expect(rateTick(775_000n, 5_000n)).toBe('0.775');
    expect(rateTick(770_000n, 10_000n)).toBe('0.77');
    expect(rateTick(12_650_000_000n, 50_000_000n)).toBe('12650');
    expect(rateTick(3_405_000n, 5_000n)).toBe('3.405');
  });

  it('draws oldest first on a nice scale whose texts sit on their guides (R-4)', () => {
    // Newest first, as the API pages them.
    const rows = [
      row('0.767', '2026-12-14T04:50:00Z'),
      row('0.779', '2026-12-14T04:45:00Z'),
      row('0.761', '2026-12-14T04:40:00Z'),
    ];
    const chart = rateChart(rows, text);
    // span 0.018 -> step 0.005; axis 0.760 .. 0.780.
    expect(chart.yLabels).toEqual(['0.780', '0.775', '0.770', '0.765', '0.760']);
    expect(chart.series[0]?.ratios).toEqual([0.05, 0.95, 0.35]);
    for (const one of rows) {
      expect(scaledRate(chart.yLabels[0] ?? '0')).toBeGreaterThanOrEqual(scaledRate(one.rate));
      expect(scaledRate(chart.yLabels.at(-1) ?? '0')).toBeLessThanOrEqual(scaledRate(one.rate));
    }
  });

  it('labels one day by the clock and several days by date and clock', () => {
    const sameDay = rateChart(
      [row('3.41', '2026-12-14T04:50:00Z'), row('3.42', '2026-12-14T04:45:00Z')],
      text,
    );
    expect(sameDay.xTicks.map((tick) => tick.label)).toEqual(['09:45', '09:50']);
    const days = rateChart(
      [row('3.41', '2026-12-14T04:50:00Z'), row('3.42', '2026-12-13T04:45:00Z')],
      text,
    );
    expect(days.xTicks.map((tick) => tick.label)).toEqual(['13.12 09:45', '14.12 09:50']);
  });

  it('reads each snapshot out: time, rate as stored, source without a series key', () => {
    const chart = rateChart([row('12655.5', '2026-12-14T04:50:00Z')], text);
    expect(chart.points).toEqual([
      {
        title: '14.12.2026 09:50',
        rows: [
          { id: 'rate', label: 'Kurs', value: '12655.5', tone: 1 },
          { id: 'source', label: 'Manba', value: 's' },
        ],
      },
    ]);
  });

  it('a flat series draws in the middle, one step either side', () => {
    const chart = rateChart(
      [row('3.41', '2026-11-17T09:00:00Z'), row('3.41', '2026-11-16T09:00:00Z')],
      text,
    );
    expect(chart.series[0]?.ratios).toEqual([0.5, 0.5]);
    expect(chart.yLabels).toEqual(['3.415', '3.410', '3.405']);
  });
});
