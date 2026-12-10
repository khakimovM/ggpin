import { AdminLoginUnlockService } from '../admin-login-unlock.service';
import type { AdminLoginGuard } from '../../auth/admin-login-guard';
import type { AdminUsersRepository } from '../admin-users.repository';

const ACTOR = { operator: 'aziz', ip: '203.0.113.9', osUser: 'root' };
const INPUT = { telegramId: '700100200', reason: 'my own typos, verified', actor: ACTOR };

function setup(opts: { admin?: boolean; count?: number; dropped?: number; redisDown?: boolean }) {
  const order: string[] = [];
  const tx = { tx: true };
  const repo = {
    transaction: jest.fn(<T>(fn: (db: unknown) => Promise<T>) => fn(tx)),
    findByTelegramId: jest.fn(() =>
      Promise.resolve(opts.admin === false ? null : { id: 'adm1', telegramId: 700100200n }),
    ),
    createAudit: jest.fn(() => {
      order.push('audit');
      return Promise.resolve('aud1');
    }),
  };
  const guard = {
    failureCount: jest.fn(() =>
      opts.redisDown === true
        ? Promise.reject(new Error('down'))
        : Promise.resolve(opts.count ?? 0),
    ),
    clearFailures: jest.fn(() => {
      order.push('clear');
      return Promise.resolve(opts.dropped ?? opts.count ?? 0);
    }),
  };
  const service = new AdminLoginUnlockService(
    repo as unknown as AdminUsersRepository,
    guard as unknown as AdminLoginGuard,
  );
  return { service, repo, guard, order, tx };
}

describe('AdminLoginUnlockService (K15 SA L-1)', () => {
  it('a locked admin: audit row first, then the window dropped, in one transaction', async () => {
    const s = setup({ count: 10 });
    await expect(s.service.unlock(INPUT)).resolves.toEqual({
      adminId: 'adm1',
      failures: 10,
      wasLocked: true,
      auditId: 'aud1',
    });
    expect(s.order).toEqual(['audit', 'clear']);
    expect(s.guard.failureCount).toHaveBeenCalledWith(700100200n);
    expect(s.repo.createAudit).toHaveBeenCalledWith(s.tx, {
      actorType: 'CLI',
      actorId: null,
      action: 'ADMIN_UPDATE',
      targetType: 'AdminUser',
      targetId: 'adm1',
      before: { loginFailures: 10 },
      after: { loginFailures: 0, operator: 'aziz', osUser: 'root' },
      reason: INPUT.reason,
      ip: '203.0.113.9',
    });
  });

  it('some failures but no lock yet: cleared and audited, wasLocked false', async () => {
    const s = setup({ count: 3 });
    await expect(s.service.unlock(INPUT)).resolves.toMatchObject({
      failures: 3,
      wasLocked: false,
      auditId: 'aud1',
    });
  });

  it('a count that grew before the delete reports what was dropped', async () => {
    const s = setup({ count: 9, dropped: 10 });
    await expect(s.service.unlock(INPUT)).resolves.toMatchObject({ failures: 10, wasLocked: true });
  });

  it('nothing to clear: no audit row, nothing deleted', async () => {
    const s = setup({ count: 0 });
    await expect(s.service.unlock(INPUT)).resolves.toEqual({
      adminId: 'adm1',
      failures: 0,
      wasLocked: false,
      auditId: null,
    });
    expect(s.repo.createAudit).not.toHaveBeenCalled();
    expect(s.guard.clearFailures).not.toHaveBeenCalled();
  });

  it('no admin with that Telegram id: NOT_FOUND, Redis untouched', async () => {
    const s = setup({ admin: false, count: 10 });
    await expect(s.service.unlock(INPUT)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(s.guard.failureCount).not.toHaveBeenCalled();
  });

  it('Redis down: the error reaches the owner (never a false "unlocked")', async () => {
    const s = setup({ redisDown: true });
    await expect(s.service.unlock(INPUT)).rejects.toThrow('down');
    expect(s.repo.createAudit).not.toHaveBeenCalled();
  });

  it('bad input is refused before any read', async () => {
    const s = setup({ count: 10 });
    await expect(s.service.unlock({ ...INPUT, telegramId: 'abc' })).rejects.toBeDefined();
    await expect(s.service.unlock({ ...INPUT, reason: 'short' })).rejects.toBeDefined();
    expect(s.repo.transaction).not.toHaveBeenCalled();
  });
});
