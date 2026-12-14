import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listUsers } from '../../../lib/api/people';
import { USERS } from '../../../lib/api/mock/fixtures-users';
import { maskTelegramId } from '../../../lib/format';
import { renderAdmin } from '../../../test/render';
import { UserPickerField, type PickedUser } from '../UserPickerField';

vi.mock('../../../lib/api/people', () => ({ listUsers: vi.fn() }));

const SARDOR = USERS[0];

function Harness({ onPick }: { onPick: (user: PickedUser | null) => void }) {
  const [value, setValue] = useState<PickedUser | null>(null);
  return (
    <UserPickerField
      label="Foydalanuvchi"
      value={value}
      onChange={(next) => {
        setValue(next);
        onPick(next);
      }}
    />
  );
}

afterEach(() => {
  vi.mocked(listUsers).mockReset();
});

describe('UserPickerField', () => {
  it('finds a user by Telegram ID and sends the internal id, showing name + masked id', async () => {
    if (SARDOR === undefined) throw new Error('fixture');
    vi.mocked(listUsers).mockResolvedValue({
      items: [SARDOR],
      meta: { page: 1, limit: 8, total: 1 },
    });
    const onPick = vi.fn();
    const user = userEvent.setup();
    renderAdmin(<Harness onPick={onPick} />);
    const box = screen.getByRole('combobox', { name: 'Foydalanuvchi' });
    await user.type(box, SARDOR.telegramId);
    const option = await screen.findByRole('option', { name: /Sardor/ });
    expect(box).toHaveAttribute('aria-expanded', 'true');
    expect(option).toHaveTextContent(maskTelegramId(SARDOR.telegramId));
    expect(option).not.toHaveTextContent(SARDOR.telegramId);
    expect(vi.mocked(listUsers).mock.calls[0]?.[0]).toMatchObject({ q: SARDOR.telegramId });
    // Keyboard: the first row is highlighted, Enter picks it (and does not submit a form).
    await user.keyboard('{ArrowDown}{ArrowUp}{Enter}');
    expect(onPick).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: SARDOR.id, name: 'Sardor' }),
    );
    const picked = screen.getByRole('group', { name: 'Foydalanuvchi' });
    expect(picked).toHaveTextContent('Sardor');
    expect(picked).toHaveTextContent(maskTelegramId(SARDOR.telegramId));
    await user.click(screen.getByRole('button', { name: 'Boshqasini tanlash' }));
    expect(onPick).toHaveBeenLastCalledWith(null);
    expect(screen.getByRole('combobox', { name: 'Foydalanuvchi' })).toBeInTheDocument();
  });

  it('says when nobody matches', async () => {
    vi.mocked(listUsers).mockResolvedValue({ items: [], meta: { page: 1, limit: 8, total: 0 } });
    const user = userEvent.setup();
    renderAdmin(<Harness onPick={vi.fn()} />);
    await user.type(screen.getByRole('combobox', { name: 'Foydalanuvchi' }), '@nobody');
    await waitFor(() => expect(screen.getByText(/Hech kim topilmadi/)).toBeInTheDocument());
    expect(screen.queryByRole('option')).toBeNull();
  });

  it('shows the search error with a retry', async () => {
    vi.mocked(listUsers).mockRejectedValueOnce(new Error('down'));
    vi.mocked(listUsers).mockResolvedValue({ items: [], meta: { page: 1, limit: 8, total: 0 } });
    const user = userEvent.setup();
    renderAdmin(<Harness onPick={vi.fn()} />);
    await user.type(screen.getByRole('combobox', { name: 'Foydalanuvchi' }), '42');
    await screen.findByText('Qidirib bo‘lmadi.');
    await user.click(screen.getByRole('button', { name: 'Qayta urinish' }));
    await waitFor(() => expect(listUsers).toHaveBeenCalledTimes(2));
  });
});
