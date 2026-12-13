import { usersFigures, type UserCounts } from '../admin-dashboard-users';

const at = (iso: string) => new Date(iso);
// Three Tashkent days: 2026-11-10 05:00 .. 2026-11-12 23:00 local.
const PERIOD = { from: at('2026-11-10T00:00:00.000Z'), to: at('2026-11-12T18:00:00.000Z') };
const PREVIOUS = { from: at('2026-11-07T06:00:00.000Z'), to: PERIOD.from };
const NONE: UserCounts = { before: 0, byDay: [], previousNew: 0, buyers: 0, toppedUp: 0 };

describe('usersFigures', () => {
  it('empty shop: a zero row for every day, totals zero', () => {
    const { users, newUsersCount } = usersFigures(PERIOD, PREVIOUS, NONE);
    expect(newUsersCount).toBe(0);
    expect(users).toEqual({
      totalCount: 0,
      previousPeriod: { from: '2026-11-07T06:00:00.000Z', to: '2026-11-10T00:00:00.000Z' },
      previousNewCount: 0,
      buyersCount: 0,
      toppedUpCount: 0,
      growth: ['2026-11-10', '2026-11-11', '2026-11-12'].map((day) => ({
        day,
        newCount: 0,
        totalCount: 0,
      })),
    });
  });

  it('running total starts from the users before the period; rows of one day add up', () => {
    const { users, newUsersCount } = usersFigures(PERIOD, PREVIOUS, {
      before: 1_000,
      byDay: [
        { day: '2026-11-12', count: 5 },
        { day: '2026-11-10', count: 3 },
        { day: '2026-11-12', count: 1 },
      ],
      previousNew: 9,
      buyers: 2,
      toppedUp: 4,
    });
    expect(users.growth).toEqual([
      { day: '2026-11-10', newCount: 3, totalCount: 1_003 },
      { day: '2026-11-11', newCount: 0, totalCount: 1_003 },
      { day: '2026-11-12', newCount: 6, totalCount: 1_009 },
    ]);
    expect(newUsersCount).toBe(9);
    expect(users.totalCount).toBe(1_009);
    expect(users).toMatchObject({ previousNewCount: 9, buyersCount: 2, toppedUpCount: 4 });
  });

  it('one-day period: a single row', () => {
    const today = { from: at('2026-11-11T19:00:00.000Z'), to: at('2026-11-12T07:30:00.000Z') };
    const { users } = usersFigures(today, PREVIOUS, {
      ...NONE,
      before: 50,
      byDay: [{ day: '2026-11-12', count: 2 }],
    });
    expect(users.growth).toEqual([{ day: '2026-11-12', newCount: 2, totalCount: 52 }]);
  });

  it('a day the period does not cover is refused (SQL and JS day buckets disagree)', () => {
    expect(() =>
      usersFigures(PERIOD, PREVIOUS, { ...NONE, byDay: [{ day: '2026-11-09', count: 1 }] }),
    ).toThrow('dashboard users: day 2026-11-09 is outside the period');
  });
});
