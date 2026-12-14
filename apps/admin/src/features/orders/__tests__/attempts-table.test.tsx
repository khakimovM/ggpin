import type { AdminOrderDetailResponse } from '@repo/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderAdmin } from '../../../test/render';
import { AttemptsTable, middleCut } from '../AttemptsTable';

type Attempt = AdminOrderDetailResponse['attempts'][number];

const REF = 'f06587bf0b4ca4e7dc820a7c3e157308af0d1de23392b5186df57f3add5d1ea4';

const ATTEMPT: Attempt = {
  id: 'att_1',
  attemptNo: 1,
  adapter: 'FRAGMENT',
  status: 'CONFIRMED',
  externalRef: REF,
  error: null,
  createdAt: '2026-12-13T17:34:00.000Z',
} as Attempt;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AttemptsTable', () => {
  it('cuts a long id in the middle', () => {
    expect(middleCut(REF)).toBe('f06587bf0b…5d1ea4');
    expect(middleCut('fr_req_8812')).toBe('fr_req_8812');
  });

  it('opens the full external id under the row and copies it', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    renderAdmin(<AttemptsTable attempts={[ATTEMPT]} />);
    expect(screen.getByText('f06587bf0b…5d1ea4')).toBeInTheDocument();
    expect(screen.queryByText(REF)).toBeNull();
    const more = screen.getByRole('button', { name: /To‘liq ko‘rish/ });
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await user.click(more);
    expect(screen.getByRole('button', { name: /Yashirish/ })).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    expect(screen.getByText(REF)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Nusxalash' }));
    expect(writeText).toHaveBeenCalledWith(REF);
    expect(await screen.findByText('Nusxalandi')).toBeInTheDocument();
    // A press on the row itself folds it again.
    await user.click(screen.getByText('FRAGMENT'));
    expect(screen.queryByText(REF)).toBeNull();
  });

  it('shows the empty state without attempts', () => {
    renderAdmin(<AttemptsTable attempts={[]} />);
    expect(screen.getByText('Hali urinish yo‘q')).toBeInTheDocument();
  });
});
