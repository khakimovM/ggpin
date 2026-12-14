// PR #71 review follow-ups of the credit user picker: Escape with the list open closes only the
// list (not the dialog); a stale answer for an older text is never shown or picked; the preview
// asks with the internal user id, and "Boshqasini tanlash" clears the preview and the code step.
import { AdminCreditPreviewResponseSchema, type AdminReviewDetailResponse } from '@repo/shared';
import { Dialog } from '@repo/ui';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { listUsers } from '../../../lib/api/people';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { USERS } from '../../../lib/api/mock/fixtures-users';
import { getCreditPreview } from '../../../lib/api/writes-payments';
import { renderAdmin } from '../../../test/render';
import { ReviewCreditDialog } from '../ReviewCreditDialog';
import { UserPickerField, type PickedUser } from '../UserPickerField';

vi.mock('../../../lib/api/people', () => ({ listUsers: vi.fn() }));
vi.mock('../../../lib/api/writes-payments', () => ({
  creditReview: vi.fn(),
  getCreditPreview: vi.fn(),
}));
vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const SARDOR = USERS[0];
const found = (items = SARDOR ? [SARDOR] : []) => ({
  items,
  meta: { page: 1, limit: 8, total: items.length },
});

function Picker({ onPick }: { onPick: (user: PickedUser | null) => void }) {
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
  vi.mocked(getCreditPreview).mockReset();
});

describe('UserPickerField inside a dialog', () => {
  it('Escape with the list open closes the list only; the next Escape closes the dialog', async () => {
    if (SARDOR === undefined) throw new Error('fixture');
    vi.mocked(listUsers).mockResolvedValue(found());
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderAdmin(
      <Dialog open onOpenChange={onOpenChange} title="Hisobga o‘tkazish" closeLabel="Yopish">
        <Picker onPick={vi.fn()} />
      </Dialog>,
    );
    const box = screen.getByRole('combobox', { name: 'Foydalanuvchi' });
    await user.type(box, SARDOR.telegramId);
    await screen.findByRole('option', { name: /Sardor/ });
    await user.keyboard('{Escape}');
    expect(box).toHaveAttribute('aria-expanded', 'false');
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('focus leaving the open list closes it, so Escape closes the dialog at once', async () => {
    if (SARDOR === undefined) throw new Error('fixture');
    vi.mocked(listUsers).mockResolvedValue(found());
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderAdmin(
      <Dialog open onOpenChange={onOpenChange} title="Hisobga o‘tkazish" closeLabel="Yopish">
        <Picker onPick={vi.fn()} />
      </Dialog>,
    );
    const box = screen.getByRole('combobox', { name: 'Foydalanuvchi' });
    await user.type(box, SARDOR.telegramId);
    await screen.findByRole('option', { name: /Sardor/ });
    await user.tab();
    expect(box).not.toHaveFocus();
    expect(box).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{Escape}');
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('a stale answer for the older text is not shown, and Enter picks nothing', async () => {
    if (SARDOR === undefined) throw new Error('fixture');
    const first = SARDOR.telegramId.slice(0, 6);
    // A's answer comes at once; B's never does (still in flight when Enter is pressed).
    vi.mocked(listUsers).mockImplementation((query) =>
      query.q === first ? Promise.resolve(found()) : new Promise(() => undefined),
    );
    const onPick = vi.fn();
    const user = userEvent.setup();
    renderAdmin(<Picker onPick={onPick} />);
    const box = screen.getByRole('combobox', { name: 'Foydalanuvchi' });
    await user.type(box, first);
    await screen.findByRole('option', { name: /Sardor/ });
    await user.type(box, '9');
    // At once, before B is even asked: A's rows are gone.
    expect(screen.queryByRole('option')).toBeNull();
    expect(box).toHaveAttribute('aria-expanded', 'false');
    await user.keyboard('{Enter}');
    expect(onPick).not.toHaveBeenCalled();
    // B is asked and still pending: A's rows still do not come back.
    await waitFor(() =>
      expect(vi.mocked(listUsers)).toHaveBeenLastCalledWith(
        expect.objectContaining({ q: `${first}9` }),
        expect.anything(),
      ),
    );
    expect(screen.queryByRole('option')).toBeNull();
    await user.keyboard('{Enter}');
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.getByText('Qidirilmoqda…')).toBeInTheDocument();
  });
});

describe('review credit to a user', () => {
  const review = {
    id: 'mkrev000002',
    intentId: null,
    amountTiyin: '7500000',
  } as AdminReviewDetailResponse;

  function asOwner(ui: ReactNode) {
    return renderAdmin(
      <MemoryRouter>
        <AdminContext.Provider value={meFixture('OWNER', new Date())}>{ui}</AdminContext.Provider>
      </MemoryRouter>,
    );
  }

  it('the preview asks with the internal id; "Boshqasini tanlash" clears preview and code step', async () => {
    if (SARDOR === undefined) throw new Error('fixture');
    vi.mocked(listUsers).mockResolvedValue(found());
    vi.mocked(getCreditPreview).mockResolvedValue(
      AdminCreditPreviewResponseSchema.parse({
        amountTiyin: '7500000',
        userId: SARDOR.id,
        blocked: false,
        purchaseFrozen: false,
        accountAgeDays: 412,
        overLimit: false,
        overrideNeeded: null,
        needsBankVerification: false,
        manualCreditsSinceRequest: {
          adjust: { count: 0, sumTiyin: '0' },
          reviewCredit: { count: 0, sumTiyin: '0' },
          since: '2026-11-17T08:00:00.000Z',
        },
      }),
    );
    const user = userEvent.setup();
    asOwner(<ReviewCreditDialog review={review} open onOpenChange={vi.fn()} />);
    await user.type(screen.getByRole('combobox', { name: 'Foydalanuvchi' }), SARDOR.telegramId);
    await screen.findByRole('option', { name: /Sardor/ });
    await user.keyboard('{Enter}');
    await screen.findByText('Hisoblashdan oldin');
    // The internal id went out, never the Telegram ID that was typed.
    const asked = vi.mocked(getCreditPreview).mock.calls.map((call) => call[1]);
    expect(asked).toContainEqual({ userId: SARDOR.id });
    expect(asked).not.toContainEqual({ userId: SARDOR.telegramId });
    await user.type(screen.getByRole('textbox', { name: 'Summani qayta kiriting' }), '75000');
    expect(await screen.findByRole('button', { name: 'Kodni olish' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Boshqasini tanlash' }));
    expect(screen.queryByText('Hisoblashdan oldin')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Kodni olish' })).toBeNull();
    expect(screen.getByRole('combobox', { name: 'Foydalanuvchi' })).toHaveValue('');
  });
});
