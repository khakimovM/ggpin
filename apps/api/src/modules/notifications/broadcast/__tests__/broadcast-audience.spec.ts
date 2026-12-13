import { audienceWhere, parseStoredAudience } from '../broadcast-audience';

const NOW = new Date('2026-12-13T07:00:00Z');
const BASE = { marketingOptOut: false, isBlocked: false, botBlockedAt: null };

describe('broadcast audience (D-72 (11))', () => {
  it('every audience excludes opted-out, blocked and bot-blocked users', () => {
    for (const audience of [
      { kind: 'all' },
      { kind: 'locale', locale: 'ru' },
      { kind: 'active', days: 30 },
      { kind: 'buyers' },
    ] as const) {
      expect(audienceWhere(audience, NOW)).toMatchObject(BASE);
    }
  });

  it('locale filters on User.locale', () => {
    expect(audienceWhere({ kind: 'locale', locale: 'uz' }, NOW)).toEqual({ ...BASE, locale: 'uz' });
  });

  it('active = lastSeenAt within the last N days of now', () => {
    expect(audienceWhere({ kind: 'active', days: 7 }, NOW)).toEqual({
      ...BASE,
      lastSeenAt: { gte: new Date('2026-12-06T07:00:00Z') },
    });
  });

  it('buyers = at least one DELIVERED order', () => {
    expect(audienceWhere({ kind: 'buyers' }, NOW)).toEqual({
      ...BASE,
      orders: { some: { status: 'DELIVERED' } },
    });
  });

  it('a stored audience that does not parse is null (never sent)', () => {
    expect(parseStoredAudience({ kind: 'everyone' })).toBeNull();
    expect(parseStoredAudience({ kind: 'active', days: 0 })).toBeNull();
    expect(parseStoredAudience({ kind: 'all' })).toEqual({ kind: 'all' });
  });
});
