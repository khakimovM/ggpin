import { AppError } from '../../../../common/exceptions/app-error';
import type { FixedWindowCounter, WindowHit } from '../../../../infra/redis/fixed-window-counter';
import type { AdminThrottle } from '../../common/admin-throttle';
import { ADMIN_LOGIN_OPEN_MAX, type AdminLoginGuard } from '../admin-login-guard';
import type { AdminLoginRequestRepository } from '../admin-login-request.repository';
import {
  ADMIN_LOGIN_START_NETWORK_LIMIT,
  AdminLoginStartGate,
  adminLoginFloodAlertKey,
  adminLoginFloodBucket,
  ADMIN_LOGIN_START_V6_AGGREGATE_LIMIT,
  adminLoginStartNetworkKeys,
} from '../admin-login-start.gate';
import type { AdminSecurityAlertsService } from '../admin-security-alerts.service';

const NOW = new Date('2030-01-01T09:00:00.000Z');

function setup(
  opts: { open?: number; due?: boolean; hit?: WindowHit | 'down'; first?: boolean } = {},
) {
  const guard = { cleanupDue: jest.fn(() => Promise.resolve(opts.due ?? false)) };
  const counter = {
    hit: jest.fn(() =>
      opts.hit === 'down'
        ? Promise.reject(new Error('redis down'))
        : Promise.resolve(opts.hit ?? { count: 1, ttlSec: 60 }),
    ),
  };
  const requests = {
    makeRoomForOpen: jest.fn((_now: Date, max: number) => {
      const open = opts.open ?? 0;
      return Promise.resolve({ open, expired: open < max ? 0 : open - max + 1 });
    }),
    deleteExpiredBefore: jest.fn(() => Promise.resolve(3)),
  };
  const alerts = { loginFlood: jest.fn(() => Promise.resolve()) };
  const throttle = { firstInWindow: jest.fn(() => Promise.resolve(opts.first ?? true)) };
  const gate = new AdminLoginStartGate(
    guard as unknown as AdminLoginGuard,
    counter as unknown as FixedWindowCounter,
    requests as unknown as AdminLoginRequestRepository,
    alerts as unknown as AdminSecurityAlertsService,
    throttle as unknown as AdminThrottle,
  );
  return { gate, counter, requests, alerts, throttle };
}

describe('start budgets: exact keys (K15 delta review)', () => {
  it.each([
    ['203.0.113.77', ['rl:adm:start:203.0.113.0/24']],
    ['203.0.113.1', ['rl:adm:start:203.0.113.0/24']],
    ['::ffff:203.0.113.9', ['rl:adm:start:203.0.113.0/24']],
    ['2001:db8:1:2:aaaa::1', ['rl:adm:start:2001:db8:1::/48', 'rl:adm:start32:2001:db8::/32']],
    ['2001:db8:1:ffff::9', ['rl:adm:start:2001:db8:1::/48', 'rl:adm:start32:2001:db8::/32']],
    ['2001:db8:2::1', ['rl:adm:start:2001:db8:2::/48', 'rl:adm:start32:2001:db8::/32']],
    // normalizeIp leaves loopback unmasked: two distinct keys, never one key counted twice.
    ['::1', ['rl:adm:start:::1', 'rl:adm:start32:::1']],
  ])('%s -> %j', (ip, keys) => {
    expect(adminLoginStartNetworkKeys(ip)).toEqual(keys);
  });
});

describe('AdminLoginStartGate', () => {
  it('counts the client network, 429 + Retry-After past the budget', async () => {
    const under = setup({ hit: { count: ADMIN_LOGIN_START_NETWORK_LIMIT.max, ttlSec: 40 } });
    await under.gate.beforeStart(NOW, '203.0.113.5');
    expect(under.counter.hit).toHaveBeenCalledWith(
      'rl:adm:start:203.0.113.0/24',
      ADMIN_LOGIN_START_NETWORK_LIMIT.windowSec,
    );
    const over = setup({ hit: { count: ADMIN_LOGIN_START_NETWORK_LIMIT.max + 1, ttlSec: 40 } });
    const refused = over.gate.beforeStart(NOW, '203.0.113.5');
    await expect(refused).rejects.toBeInstanceOf(AppError);
    await expect(refused).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      headers: { 'Retry-After': '40' },
    });
    expect(over.requests.makeRoomForOpen).not.toHaveBeenCalled();
  });

  it('IPv6 counts its /48 (10/min) and its /32 (30/min); either over is 429', async () => {
    const s = setup({ hit: { count: 1, ttlSec: 60 } });
    await s.gate.beforeStart(NOW, '2001:db8:1:2::5');
    expect(s.counter.hit.mock.calls).toEqual([
      ['rl:adm:start:2001:db8:1::/48', 60],
      ['rl:adm:start32:2001:db8::/32', 60],
    ]);
    const agg = setup();
    agg.counter.hit
      .mockResolvedValueOnce({ count: 3, ttlSec: 50 })
      .mockResolvedValueOnce({ count: ADMIN_LOGIN_START_V6_AGGREGATE_LIMIT.max + 1, ttlSec: 50 });
    await expect(agg.gate.beforeStart(NOW, '2001:db8:9::1')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
    });
  });

  it('Redis down: the network budget is skipped, the start goes on', async () => {
    await expect(setup({ hit: 'down' }).gate.beforeStart(NOW, '203.0.113.5')).resolves.toBe(
      undefined,
    );
  });

  it('under the open-link cap nothing is evicted and nobody is alerted', async () => {
    const s = setup({ open: ADMIN_LOGIN_OPEN_MAX - 1 });
    await s.gate.beforeStart(NOW, '203.0.113.5');
    expect(s.requests.makeRoomForOpen).toHaveBeenCalledWith(NOW, ADMIN_LOGIN_OPEN_MAX);
    expect(s.alerts.loginFlood).not.toHaveBeenCalled();
  });

  it('at the cap the start is NOT refused: room is made (oldest links expired)', async () => {
    const s = setup({ open: ADMIN_LOGIN_OPEN_MAX + 4 });
    await expect(s.gate.beforeStart(NOW, '203.0.113.5')).resolves.toBe(undefined);
    expect(s.requests.makeRoomForOpen).toHaveBeenCalledWith(NOW, ADMIN_LOGIN_OPEN_MAX);
    expect(s.alerts.loginFlood).toHaveBeenCalledTimes(1);
  });

  it('the flood alert goes once per window; gate key and job ref share the bucket', async () => {
    const first = setup({ open: ADMIN_LOGIN_OPEN_MAX, first: true });
    await first.gate.beforeStart(NOW, null);
    const bucket = adminLoginFloodBucket(NOW);
    expect(bucket).toBe(Math.floor(NOW.getTime() / 600_000));
    expect(first.throttle.firstInWindow).toHaveBeenCalledWith(adminLoginFloodAlertKey(bucket), 600);
    expect(first.alerts.loginFlood).toHaveBeenCalledWith(
      String(bucket),
      ADMIN_LOGIN_OPEN_MAX,
      ADMIN_LOGIN_OPEN_MAX,
      NOW,
    );
    const again = setup({ open: ADMIN_LOGIN_OPEN_MAX, first: false });
    await again.gate.beforeStart(NOW, null);
    expect(again.alerts.loginFlood).not.toHaveBeenCalled();
  });

  it('cleans long-expired rows only when due; a failed cleanup never blocks a start', async () => {
    const idle = setup({ due: false });
    await idle.gate.beforeStart(NOW, null);
    expect(idle.requests.deleteExpiredBefore).not.toHaveBeenCalled();
    const due = setup({ due: true });
    await due.gate.beforeStart(NOW, null);
    expect(due.requests.deleteExpiredBefore).toHaveBeenCalledWith(
      new Date(NOW.getTime() - 86_400_000),
    );
    const broken = setup({ due: true });
    broken.requests.deleteExpiredBefore.mockRejectedValueOnce(new Error('db down'));
    await expect(broken.gate.beforeStart(NOW, null)).resolves.toBe(undefined);
  });
});
