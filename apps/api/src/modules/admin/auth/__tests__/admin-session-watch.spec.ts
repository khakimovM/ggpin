import type { AdminUser } from '@repo/db';
import type { RedisService } from '../../../../infra/redis/redis.service';
import type { AdminSecurityAlertsService } from '../admin-security-alerts.service';
import { AdminSessionWatch, type WatchedSession } from '../admin-session-watch';

const NOW = new Date('2030-01-01T09:00:00.000Z');
const ADMIN = { id: 'adm1', telegramId: 5_550_001_234n, name: 'A', role: 'OWNER' } as AdminUser;
const SESSION: WatchedSession = { id: 'ses1', ip: '10.1.2.x', userAgent: 'UA/1', admin: ADMIN };

function setup(redisAnswer: 'OK' | null | 'throw' = 'OK') {
  const set = jest.fn(() =>
    redisAnswer === 'throw' ? Promise.reject(new Error('down')) : Promise.resolve(redisAnswer),
  );
  const redis = { client: { set } } as unknown as RedisService;
  const alerts = { sessionNewIp: jest.fn(() => Promise.resolve()), sessionUaChanged: jest.fn() };
  const watch = new AdminSessionWatch(redis, alerts as unknown as AdminSecurityAlertsService);
  return { watch, set, alerts };
}

describe('AdminSessionWatch (K15 A-2)', () => {
  it('compares the stored User-Agent exactly (null only matches null)', () => {
    const { watch } = setup();
    expect(watch.userAgentChanged(SESSION, 'UA/1')).toBe(false);
    expect(watch.userAgentChanged(SESSION, 'UA/2')).toBe(true);
    expect(watch.userAgentChanged(SESSION, null)).toBe(true);
    expect(watch.userAgentChanged({ ...SESSION, userAgent: null }, null)).toBe(false);
  });

  it('the same /24 is no new network: no Redis write, no alert', async () => {
    const { watch, set, alerts } = setup();
    await watch.checkAddress(SESSION, { ip: '10.1.2.200', userAgent: 'UA/1' }, NOW);
    expect(set).not.toHaveBeenCalled();
    expect(alerts.sessionNewIp).not.toHaveBeenCalled();
  });

  it('a new /24 alerts once: the gate (SET NX) decides', async () => {
    const first = setup('OK');
    await first.watch.checkAddress(SESSION, { ip: '10.9.9.9', userAgent: 'UA/1' }, NOW);
    expect(first.alerts.sessionNewIp).toHaveBeenCalledWith(
      'ses1',
      ADMIN,
      '10.1.2.x',
      { ip: '10.9.9.9', userAgent: 'UA/1' },
      NOW,
    );
    const again = setup(null);
    await again.watch.checkAddress(SESSION, { ip: '10.9.9.9', userAgent: 'UA/1' }, NOW);
    expect(again.alerts.sessionNewIp).not.toHaveBeenCalled();
  });

  it('Redis down: the alert still goes (the outbox job id dedupes)', async () => {
    const { watch, alerts } = setup('throw');
    await watch.checkAddress(SESSION, { ip: '10.9.9.9', userAgent: 'UA/1' }, NOW);
    expect(alerts.sessionNewIp).toHaveBeenCalledTimes(1);
  });

  it('no login address or no request address: nothing to compare', async () => {
    const { watch, alerts } = setup();
    await watch.checkAddress({ ...SESSION, ip: null }, { ip: '10.9.9.9', userAgent: null }, NOW);
    await watch.checkAddress(SESSION, { ip: null, userAgent: null }, NOW);
    expect(alerts.sessionNewIp).not.toHaveBeenCalled();
  });
});
