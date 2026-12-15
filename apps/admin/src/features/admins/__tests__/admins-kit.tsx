// Shared helpers of the S9b dialog tests (not a test file itself).
import type { AdminAccount, AdminPermission } from '@repo/shared';
import { screen } from '@testing-library/react';
import type userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { expect } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { ADMINS } from '../../../lib/api/mock/fixtures-ops';
import { renderAdmin } from '../../../test/render';

export { fill } from '../../../test/fill';
export const REASON = 'Yangi navbatchi operator kerak';
export const NOW = new Date('2026-11-24T09:00:00Z');

export function adminAt(index: number): AdminAccount {
  const admin = ADMINS[index];
  if (admin === undefined) throw new Error('fixture');
  return admin;
}

export function asOwner(ui: ReactNode, without: readonly AdminPermission[] = []) {
  const me = meFixture('OWNER', NOW);
  const value = { ...me, permissions: me.permissions.filter((p) => !without.includes(p)) };
  return renderAdmin(
    <MemoryRouter>
      <AdminContext.Provider value={value}>{ui}</AdminContext.Provider>
    </MemoryRouter>,
  );
}

/**
 * The code arrives as ONE paste into the focused first box (OtpInput's paste path, as an OS
 * autofill would), not six key presses: each press re-rendered the whole dialog, which pushed
 * these cases past the 5 s default under the parallel turbo run. Per-key typing is OtpInput's own
 * test's business.
 */
export async function typeCode(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Kodni olish' }));
  expect(await screen.findByText(/amal qiladi/)).toBeInTheDocument();
  // The box takes its focus in a passive effect, after the paint `findByText` already saw: on a
  // slow runner a paste could run first and be lost. The click does not depend on that order.
  const box = screen.getByRole('textbox', { name: 'Kod, 1-raqam' });
  await user.click(box);
  await user.paste('123456');
  expect(box).toHaveValue('1');
}

export function result(admin: AdminAccount, applied = true) {
  return { admin, auditId: 'a0000000000000000000000000000001', applied };
}

/** The dialog's submit button: "Yopish" is both the end-sessions CTA and the close icon's name. */
export function submitButton(name: string): HTMLElement {
  const found = screen
    .getAllByRole('button', { name })
    .find((button) => button.getAttribute('type') === 'submit');
  if (found === undefined) throw new Error(`no submit button "${name}"`);
  return found;
}
