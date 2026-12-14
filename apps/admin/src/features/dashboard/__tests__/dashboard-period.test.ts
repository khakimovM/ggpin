import { describe, expect, it } from 'vitest';
import {
  DEFAULT_DASHBOARD_PERIOD,
  dashboardQuery,
  daysBetween,
  isDay,
  presetDays,
  rangeProblem,
  selectionDays,
  tashkentToday,
} from '../dashboard-period';

// 2026-12-14 21:30 UTC is already 2026-12-15 02:30 in Tashkent (UTC+5).
const LATE = new Date('2026-12-14T21:30:00Z');
const NOON = new Date('2026-12-14T07:00:00Z');

describe('dashboard period', () => {
  it('opens on 30 days', () => {
    expect(DEFAULT_DASHBOARD_PERIOD).toBe('month');
  });

  it('counts days in Tashkent, not in UTC', () => {
    expect(tashkentToday(NOON)).toBe('2026-12-14');
    expect(tashkentToday(LATE)).toBe('2026-12-15');
  });

  it('gives each preset its days, today included', () => {
    expect(presetDays('today', NOON)).toEqual({ from: '2026-12-14', to: '2026-12-14' });
    expect(presetDays('week', NOON)).toEqual({ from: '2026-12-08', to: '2026-12-14' });
    expect(presetDays('month', NOON)).toEqual({ from: '2026-11-15', to: '2026-12-14' });
    expect(presetDays('quarter', NOON)).toEqual({ from: '2026-09-16', to: '2026-12-14' });
    expect(daysBetween('2026-09-16', '2026-12-14')).toBe(90);
  });

  it('sends the API presets as they are', () => {
    for (const period of ['today', 'week', 'month'] as const) {
      expect(dashboardQuery({ period, from: '', to: '' }, NOON)).toEqual({ period });
    }
  });

  it('sends 90 days as a range of whole Tashkent days, the same all day', () => {
    const quarter = { period: 'quarter', from: '', to: '' } as const;
    const expected = {
      period: 'range',
      from: '2026-09-15T19:00:00.000Z',
      to: '2026-12-14T19:00:00.000Z',
    };
    expect(dashboardQuery(quarter, NOON)).toEqual(expected);
    expect(dashboardQuery(quarter, new Date('2026-12-14T18:59:00Z'))).toEqual(expected);
  });

  it('sends a picked range from the first midnight to the midnight after the last day', () => {
    expect(dashboardQuery({ period: 'range', from: '2026-11-01', to: '2026-11-30' }, NOON)).toEqual(
      {
        period: 'range',
        from: '2026-10-31T19:00:00.000Z',
        to: '2026-11-30T19:00:00.000Z',
      },
    );
  });

  it('asks nothing for a range the API would refuse, and says why', () => {
    expect(rangeProblem('', '2026-12-01', NOON)).toBe('incomplete');
    expect(rangeProblem('2026-02-30', '2026-03-01', NOON)).toBe('incomplete');
    expect(rangeProblem('2026-12-10', '2026-12-01', NOON)).toBe('order');
    expect(rangeProblem('2026-12-10', '2026-12-15', NOON)).toBe('future');
    expect(rangeProblem('2025-12-13', '2026-12-14', NOON)).toBe('tooLong');
    expect(rangeProblem('2025-12-14', '2026-12-14', NOON)).toBeNull();
    expect(
      dashboardQuery({ period: 'range', from: '2026-12-10', to: '2026-12-01' }, NOON),
    ).toBeNull();
  });

  it('shows the days of the current period in the date inputs', () => {
    expect(selectionDays({ period: 'week', from: 'x', to: 'y' }, NOON)).toEqual({
      from: '2026-12-08',
      to: '2026-12-14',
    });
    expect(selectionDays({ period: 'range', from: '2026-12-01', to: '' }, NOON)).toEqual({
      from: '2026-12-01',
      to: '',
    });
    expect(isDay('2026-12-14')).toBe(true);
    expect(isDay('14.12.2026')).toBe(false);
  });
});
