import { parseQuietHours, quietUntil } from '../broadcast-schedule';

// Tashkent is UTC+5 all year: 22:00 Tashkent = 17:00Z, 09:00 Tashkent = 04:00Z.
const at = (iso: string): Date => new Date(iso);
const DEFAULT = parseQuietHours('22:00-09:00');

describe('broadcast quiet hours (Tashkent, D-72 (11))', () => {
  it.each([
    ['21:59:59 Tashkent is outside', '2026-12-12T16:59:59Z', null],
    [
      '22:00:00 Tashkent is inside until 09:00 next day',
      '2026-12-12T17:00:00Z',
      '2026-12-13T04:00:00.000Z',
    ],
    [
      '00:30 Tashkent is inside until 09:00 the same day',
      '2026-12-12T19:30:00Z',
      '2026-12-13T04:00:00.000Z',
    ],
    ['08:59:59 Tashkent is inside until 09:00', '2026-12-13T03:59:59Z', '2026-12-13T04:00:00.000Z'],
    ['09:00:00 Tashkent is outside', '2026-12-13T04:00:00Z', null],
    ['noon Tashkent is outside', '2026-12-13T07:00:00Z', null],
  ])('%s', (_name, now, expected) => {
    const until = quietUntil(at(now), DEFAULT);
    expect(until === null ? null : until.toISOString()).toBe(expected);
  });

  it('a window inside one day (13:00-14:00) does not cross midnight', () => {
    const window = parseQuietHours('13:00-14:00');
    expect(quietUntil(at('2026-12-13T07:59:00Z'), window)).toBeNull(); // 12:59
    expect(quietUntil(at('2026-12-13T08:00:00Z'), window)?.toISOString()).toBe(
      '2026-12-13T09:00:00.000Z',
    );
    expect(quietUntil(at('2026-12-13T09:00:00Z'), window)).toBeNull(); // 14:00
  });

  it('equal ends mean no quiet hours', () => {
    expect(parseQuietHours('00:00-00:00')).toBeNull();
    expect(quietUntil(at('2026-12-12T20:00:00Z'), null)).toBeNull();
  });

  it('refuses a malformed value', () => {
    expect(() => parseQuietHours('22-09')).toThrow('HH:MM-HH:MM');
  });
});
