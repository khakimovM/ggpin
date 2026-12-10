import type { AdminActor } from '../../../../common/admin/audit-actor';
import type { ReviewEffects } from '../../../payments/review-effects';
import type { WalletUnfreezeService } from '../../../wallet/wallet-unfreeze.service';
import type { AdminUserActionsRepository } from '../admin-user-actions.repository';
import { AdminUserActionsService } from '../admin-user-actions.service';

// K15 A-3: unblock and unfreeze always need the admin's step-up code. Without a verified one the
// answer is OTP_REQUIRED before anything is read, locked or written; a given code is checked first.
function setup() {
  const touched: string[] = [];
  const repo = new Proxy(
    {},
    {
      get: (_target, name) => () => {
        touched.push(String(name));
        return Promise.reject(new Error('repository must not be reached'));
      },
    },
  ) as unknown as AdminUserActionsRepository;
  const unfreezes = {
    unfreeze: () => {
      touched.push('unfreeze');
      return Promise.reject(new Error('service must not be reached'));
    },
  } as unknown as WalletUnfreezeService;
  const service = new AdminUserActionsService(repo, unfreezes, {} as ReviewEffects, {
    now: () => new Date(),
  });
  return { service, touched };
}

const actor = (stepUp?: AdminActor['stepUp']): AdminActor =>
  ({
    kind: 'ADMIN',
    adminId: 'a1',
    sessionId: 's1',
    ip: null,
    permission: 'users.unblock',
    request: { auditId: 'audit1', requestHash: 'h' },
    deadline: { receivedAtMs: 0, clock: { nowMs: () => 0 } },
    ...(stepUp === undefined ? {} : { stepUp }),
  }) as unknown as AdminActor;

describe('AdminUserActionsService unlock step-up (K15 A-3)', () => {
  it.each(['unblock', 'unfreeze'] as const)(
    '%s without a code: OTP_REQUIRED, nothing reached',
    async (action) => {
      const { service, touched } = setup();
      const permission = action === 'unblock' ? 'users.unblock' : 'users.unfreeze';
      const who = { ...actor(), permission } as AdminActor;
      await expect(
        service[action](who, 'cmuser000000000000000001', 'checked reason'),
      ).rejects.toMatchObject({
        code: 'VALIDATION_ERROR',
        details: { field: 'otp', reason: 'OTP_REQUIRED' },
      });
      expect(touched).toEqual([]);
    },
  );

  it('a given code is verified (with no server flags) before the work', async () => {
    const { service, touched } = setup();
    const verify = jest.fn().mockRejectedValue(new Error('code checked first'));
    await expect(
      service.unblock(actor({ verify }), 'cmuser000000000000000001', 'checked reason'),
    ).rejects.toThrow('code checked first');
    expect(verify).toHaveBeenCalledWith([]);
    expect(touched).toEqual([]);
  });
});
