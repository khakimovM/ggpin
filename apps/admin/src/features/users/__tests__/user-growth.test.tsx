import type { AdminDashboardResponse } from '@repo/shared';
import { fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderAdmin } from '../../../test/render';
import { UsersPanel } from '../UsersPanel';
import {
  growthPoints,
  newUsersChange,
  niceCount,
  userGrowthChart,
  userTiles,
} from '../user-growth-model';

const NNBSP = ' ';
type Users = AdminDashboardResponse['users'];

const GROWTH: Users['growth'] = [
  { day: '2026-11-10', newCount: 30, totalCount: 1_030 },
  { day: '2026-11-11', newCount: 0, totalCount: 1_030 },
  { day: '2026-11-12', newCount: 45, totalCount: 1_075 },
];
const USERS: Users = {
  totalCount: 1_075,
  previousPeriod: { from: '2026-11-07T00:00:00.000Z', to: '2026-11-10T00:00:00.000Z' },
  previousNewCount: 60,
  buyersCount: 12,
  toppedUpCount: 20,
  growth: GROWTH,
};

describe('user growth mapping', () => {
  it('tiles: counts grouped by thousands', () => {
    expect(userTiles(USERS, 75)).toEqual([
      { id: 'total', value: `1${NNBSP}075` },
      { id: 'new', value: '75' },
      { id: 'buyers', value: '12' },
      { id: 'toppedUp', value: '20' },
    ]);
  });

  it('change against the previous window: rounded percent, flat, from zero', () => {
    expect(newUsersChange(75, 60)).toEqual({ kind: 'up', percent: 25, previous: 60 });
    expect(newUsersChange(30, 60)).toEqual({ kind: 'down', percent: 50, previous: 60 });
    expect(newUsersChange(60, 60)).toEqual({ kind: 'flat', previous: 60 });
    // Under half a percent reads as flat, not "0% more".
    expect(newUsersChange(1001, 1000)).toEqual({ kind: 'flat', previous: 1000 });
    expect(newUsersChange(5, 0)).toEqual({ kind: 'fromZero' });
    expect(newUsersChange(0, 0)).toEqual({ kind: 'flat', previous: 0 });
  });

  it('nice axis steps: 1, 2 or 5 x 10^n', () => {
    expect([0, 1, 2, 3, 7, 10, 11, 45, 75, 101, 999].map(niceCount)).toEqual([
      1, 1, 2, 5, 10, 10, 20, 50, 100, 200, 1000,
    ]);
  });

  it('chart: the total line spans from the users before the period; bars on their own scale', () => {
    const chart = userGrowthChart(GROWTH);
    // floor 1 000 (before the first day), span nice(75) = 100.
    expect(chart.yLabels).toEqual([`1${NNBSP}100`, `1${NNBSP}050`, `1${NNBSP}000`]);
    expect(chart.series[0]?.ratios).toEqual([0.3, 0.3, 0.75]);
    expect(chart.barTop).toBe(50);
    expect(chart.bars.map((bar) => bar.ratio)).toEqual([0.6, 0, 0.9]);
    expect(chart.xTicks.map((tick) => tick.label)).toEqual(['10.11', '11.11', '12.11']);
  });

  it('readout: the day, its running total and its new users', () => {
    expect(growthPoints(GROWTH.slice(0, 1), { total: 'Jami', new: 'Kunlik yangi' })).toEqual([
      {
        title: '10.11.2026',
        rows: [
          { id: 'total', label: 'Jami', value: `1${NNBSP}030`, tone: 7 },
          { id: 'new', label: 'Kunlik yangi', value: '+30', tone: 2 },
        ],
      },
    ]);
  });

  it('chart: a span of one user has an empty middle label', () => {
    const chart = userGrowthChart([{ day: '2026-11-12', newCount: 1, totalCount: 5 }]);
    expect(chart.yLabels).toEqual(['5', '', '4']);
  });

  it('chart: no rows and a single row do not divide by zero', () => {
    expect(userGrowthChart([]).series[0]?.ratios).toEqual([]);
    const one = userGrowthChart([{ day: '2026-11-12', newCount: 0, totalCount: 0 }]);
    expect(one.series[0]?.ratios).toEqual([0]);
    expect(one.bars).toEqual([{ day: '2026-11-12', ratio: 0, count: 0 }]);
  });
});

describe('UsersPanel', () => {
  it('shows the tiles, the change and the growth chart', () => {
    renderAdmin(<UsersPanel users={USERS} newUsersCount={75} />);
    expect(
      screen.getByRole('heading', { name: 'Foydalanuvchilar statistikasi' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Jami foydalanuvchilar')).toBeInTheDocument();
    expect(screen.getByText('Xarid qilganlar')).toBeInTheDocument();
    expect(
      screen.getByText('Yangi foydalanuvchilar oldingi davrdan 25% ko‘p (avval: 60)'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('img', {
        name: `Foydalanuvchilar o‘sishi: davrda 75 ta yangi, jami 1${NNBSP}075 ta`,
      }),
    ).toBeInTheDocument();
  });

  it('one day (today): a hint instead of a one-point chart', () => {
    const today: Users = { ...USERS, growth: GROWTH.slice(-1) };
    renderAdmin(<UsersPanel users={today} newUsersCount={45} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(
      screen.getByText('Kunlik grafik uchun kamida 2 kunlik davrni tanlang'),
    ).toBeInTheDocument();
  });

  it('hovering a day shows its readout and lifts its bar', () => {
    const { container } = renderAdmin(<UsersPanel users={USERS} newUsersCount={75} />);
    const layer = screen.getByRole('group', { name: /^Foydalanuvchilar o‘sishi/ });
    fireEvent.focus(layer);
    expect(screen.getByRole('status').textContent).toBe(
      `12.11.2026 — Jami: 1${NNBSP}075, Kunlik yangi: +45`,
    );
    const bars = container.querySelectorAll('.bg-chart-2.rounded-t-\\[2px\\]');
    expect(bars).toHaveLength(3);
    expect(bars[2]).toHaveAttribute('data-active');
    expect(bars[0]).toHaveClass('opacity-40');
  });

  it('no users yet: the empty text, zeros in the tiles', () => {
    const empty: Users = {
      ...USERS,
      totalCount: 0,
      previousNewCount: 0,
      buyersCount: 0,
      toppedUpCount: 0,
      growth: [],
    };
    renderAdmin(<UsersPanel users={empty} newUsersCount={0} />);
    expect(screen.getByText('Bu davr uchun maʼlumot yo‘q')).toBeInTheDocument();
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(screen.getAllByText('0')).toHaveLength(4);
  });
});
