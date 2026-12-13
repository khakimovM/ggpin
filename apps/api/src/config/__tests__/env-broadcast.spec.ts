import { EnvValidationError } from '../env';
import { buildTestEnv } from './test-env';

describe('loadEnv: broadcast limits (docs/07 «Rassilka», D-72 (11))', () => {
  it('defaults: 2 a day, quiet 22:00-09:00, 25 per second', () => {
    const env = buildTestEnv();
    expect(env.BROADCAST_DAILY_MAX).toBe(2);
    expect(env.BROADCAST_QUIET_HOURS).toBe('22:00-09:00');
    expect(env.BROADCAST_RATE_PER_SEC).toBe(25);
  });

  it('accepts values in range', () => {
    const env = buildTestEnv({
      BROADCAST_DAILY_MAX: '10',
      BROADCAST_QUIET_HOURS: '00:00-00:00',
      BROADCAST_RATE_PER_SEC: '1',
    });
    expect(env.BROADCAST_DAILY_MAX).toBe(10);
    expect(env.BROADCAST_QUIET_HOURS).toBe('00:00-00:00');
    expect(env.BROADCAST_RATE_PER_SEC).toBe(1);
  });

  it.each([
    ['BROADCAST_DAILY_MAX', '0'],
    ['BROADCAST_DAILY_MAX', '11'],
    ['BROADCAST_QUIET_HOURS', '22-09'],
    ['BROADCAST_QUIET_HOURS', '24:00-09:00'],
    ['BROADCAST_QUIET_HOURS', '22:60-09:00'],
    ['BROADCAST_RATE_PER_SEC', '26'],
    ['BROADCAST_RATE_PER_SEC', '0'],
  ])('refuses %s=%j', (key, value) => {
    expect(() => buildTestEnv({ [key]: value })).toThrow(EnvValidationError);
  });
});
