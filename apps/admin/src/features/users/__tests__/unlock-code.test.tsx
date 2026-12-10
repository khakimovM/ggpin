// K15 A-3: lifting a block or a freeze asks for the admin's step-up code, bound to this user; a
// block or a freeze does not. The API modules are faked (the API decides; the SPA only asks).
import type { AdminUserDetailResponse } from '@repo/shared';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { requestConfirmation } from '../../../lib/api/confirmations';
import { USERS } from '../../../lib/api/mock/fixtures-users';
import { changeUserState } from '../../../lib/api/writes-users';
import { fill } from '../../../test/fill';
import { asOwner, typeCode } from '../../admins/__tests__/admins-kit';
import { UserStateDialog } from '../UserStateDialog';

vi.mock('../../../lib/api/writes-users', async (original) => ({
  ...(await original<typeof import('../../../lib/api/writes-users')>()),
  changeUserState: vi.fn(),
}));
vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const REASON = 'Egasi bilan tekshirildi';

function target(): AdminUserDetailResponse {
  const row = USERS[0];
  if (row === undefined) throw new Error('fixture');
  return {
    ...row,
    lastName: null,
    photoUrl: null,
    phone: null,
    referralCode: 'X',
    referredBy: null,
    activeSessionsCount: 0,
    notes: [],
    isBlocked: true,
    purchaseFrozen: true,
  };
}

const state = (id: string, applied = true) => ({
  userId: id,
  isBlocked: false,
  purchaseFrozen: false,
  revokedSessions: 0,
  auditId: applied ? 'a0000000000000000000000000000001' : null,
  applied,
});

afterEach(() => {
  vi.mocked(changeUserState).mockReset();
  vi.mocked(requestConfirmation).mockReset();
});

describe('unblock / unfreeze: the code step', { timeout: 30_000 }, () => {
  it.each([
    ['users.unblock', 'Blokdan chiqarish'],
    ['users.unfreeze', 'Ochish'],
  ] as const)(
    '%s: save waits for the code, which is bound to the user and sent',
    async (kind, cta) => {
      const user = userEvent.setup();
      const who = target();
      vi.mocked(requestConfirmation).mockResolvedValue({ challengeId: 'ch_un', expiresInSec: 180 });
      vi.mocked(changeUserState).mockResolvedValue(state(who.id));
      asOwner(
        <UserStateDialog kind={kind} user={who} name="@sardor_r" open onOpenChange={vi.fn()} />,
      );
      await fill(user, screen.getByRole('textbox', { name: /Sabab/ }), REASON);
      const save = screen
        .getAllByRole('button', { name: cta })
        .find((button) => button.getAttribute('type') === 'submit');
      if (save === undefined) throw new Error('no submit');
      expect(save).toBeDisabled();
      await typeCode(user);
      expect(requestConfirmation).toHaveBeenCalledWith({ action: kind, targetId: who.id });
      expect(save).toBeEnabled();
      await user.click(save);
      await waitFor(() => expect(changeUserState).toHaveBeenCalledTimes(1));
      expect(vi.mocked(changeUserState).mock.calls[0]?.slice(0, 3)).toEqual([
        kind,
        who.id,
        { reason: REASON, otp: { challengeId: 'ch_un', code: '123456' } },
      ]);
    },
  );

  it('block: no code step, the body is the reason only', async () => {
    const user = userEvent.setup();
    const who = { ...target(), isBlocked: false };
    vi.mocked(changeUserState).mockResolvedValue({ ...state(who.id), isBlocked: true });
    asOwner(
      <UserStateDialog
        kind="users.block"
        user={who}
        name="@sardor_r"
        open
        onOpenChange={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Kodni olish' })).toBeNull();
    await fill(user, screen.getByRole('textbox', { name: /Sabab/ }), REASON);
    const save = screen
      .getAllByRole('button', { name: 'Bloklash' })
      .find((button) => button.getAttribute('type') === 'submit');
    if (save === undefined) throw new Error('no submit');
    await user.click(save);
    await waitFor(() => expect(changeUserState).toHaveBeenCalledTimes(1));
    expect(vi.mocked(changeUserState).mock.calls[0]?.[2]).toEqual({ reason: REASON });
    expect(requestConfirmation).not.toHaveBeenCalled();
  });
});
