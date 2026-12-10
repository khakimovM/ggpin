import type { AdminUser } from '@repo/db';
import type { AdminUsersRepository } from '../../admins/admin-users.repository';
import type { AdminThrottle } from '../../common/admin-throttle';
import type { AdminLoginGuard, FailureHit } from '../admin-login-guard';
import {
  AdminLoginLimits,
  adminCodeQuotaAlertKey,
  adminCodeQuotaBucket,
} from '../admin-login-limits.service';
import type { AdminLoginRequestRepository } from '../admin-login-request.repository';
import { alertRefDigest, type AdminSecurityAlertsService } from '../admin-security-alerts.service';

const NOW = new Date('2030-01-01T09:00:00.000Z');
const TID = 5_550_001_234n;
const ADMIN = { id: 'adm1', telegramId: TID, name: 'Aziz', role: 'OWNER' } as AdminUser;

function setup(opts: { hit?: FailureHit | null; first?: boolean }) {
  const calls: string[] = [];
  const guard = {
    isLocked: jest.fn(() => Promise.resolve(false)),
    recordFailure: jest.fn(() => Promise.resolve(opts.hit ?? null)),
  };
  const requests = {
    expireOpenOf: jest.fn(() => Promise.resolve(1)),
    transaction: jest.fn((fn: (tx: unknown) => Promise<unknown>) => fn({})),
  };
  const admins = { findByTelegramId: jest.fn(() => Promise.resolve(ADMIN)) };
  const alerts = {
    codeExhausted: jest.fn(() => {
      calls.push('codeExhausted');
      return Promise.resolve();
    }),
    loginLocked: jest.fn(() => {
      calls.push('loginLocked');
      return Promise.resolve();
    }),
    codeQuotaExhausted: jest.fn(() => {
      calls.push('codeQuota');
      return Promise.resolve();
    }),
  };
  const throttle = { firstInWindow: jest.fn(() => Promise.resolve(opts.first ?? true)) };
  const limits = new AdminLoginLimits(
    guard as unknown as AdminLoginGuard,
    requests as unknown as AdminLoginRequestRepository,
    admins as unknown as AdminUsersRepository,
    alerts as unknown as AdminSecurityAlertsService,
    throttle as unknown as AdminThrottle,
  );
  return { limits, guard, requests, alerts, calls, throttle };
}

const wrong = (attempts: number) => ({
  loginRequestId: 'lr1',
  telegramId: TID,
  attempts,
  client: { ip: '10.1.2.3', userAgent: null },
  now: NOW,
});

describe('AdminLoginLimits', () => {
  it('a wrong code under both limits is counted and alerts nobody', async () => {
    const s = setup({ hit: { count: 3, justLocked: false, windowEndSec: 1 } });
    await s.limits.wrongCode(wrong(3));
    expect(s.guard.recordFailure).toHaveBeenCalledWith(TID, NOW);
    expect(s.calls).toEqual([]);
  });

  it('the 5th wrong attempt of a code alerts "code used up" once', async () => {
    const s = setup({ hit: { count: 5, justLocked: false, windowEndSec: 1 } });
    await s.limits.wrongCode(wrong(5));
    expect(s.calls).toEqual(['codeExhausted']);
    expect(s.alerts.codeExhausted).toHaveBeenCalledWith(
      'lr1',
      TID,
      ADMIN,
      5,
      { ip: '10.1.2.3', userAgent: null },
      NOW,
    );
  });

  it('the failure that locks expires the open codes and alerts the lock', async () => {
    const s = setup({ hit: { count: 10, justLocked: true, windowEndSec: 1_893_490_000 } });
    await s.limits.wrongCode(wrong(5));
    expect(s.requests.expireOpenOf).toHaveBeenCalledWith(TID, {});
    expect(s.calls).toEqual(['codeExhausted', 'loginLocked']);
    expect(s.alerts.loginLocked).toHaveBeenCalledWith(TID, ADMIN, 10, 30, '1893490000', NOW);
  });

  it('after the lock (count past it) no second lock alert', async () => {
    const s = setup({ hit: { count: 11, justLocked: false, windowEndSec: 1 } });
    await s.limits.wrongCode(wrong(1));
    expect(s.calls).toEqual([]);
  });

  it('Redis down (no hit): the per-code alert still goes, no lock', async () => {
    const s = setup({ hit: null });
    await s.limits.wrongCode(wrong(5));
    expect(s.calls).toEqual(['codeExhausted']);
  });

  it('the code quota alert goes once per window; gate and job id share the epoch bucket', async () => {
    const first = setup({ first: true });
    await first.limits.codeQuotaExhausted(ADMIN, NOW);
    expect(first.calls).toEqual(['codeQuota']);
    const bucket = Math.floor(NOW.getTime() / 600_000);
    expect(adminCodeQuotaBucket(NOW)).toBe(bucket);
    const key = adminCodeQuotaAlertKey(TID, bucket);
    expect(key).toBe(`adm:alert:code-quota:${alertRefDigest(TID.toString())}:${String(bucket)}`);
    expect(key).not.toContain(TID.toString());
    expect(first.throttle.firstInWindow).toHaveBeenCalledWith(key, 600);
    expect(first.alerts.codeQuotaExhausted).toHaveBeenCalledWith(ADMIN, String(bucket), NOW);
    const again = setup({ first: false });
    await again.limits.codeQuotaExhausted(ADMIN, NOW);
    expect(again.calls).toEqual([]);
  });
});
