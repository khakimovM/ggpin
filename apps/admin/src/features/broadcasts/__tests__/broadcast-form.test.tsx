import type { AdminBroadcast, AdminRole } from '@repo/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { BROADCAST_FIXTURES } from '../../../lib/api/mock/fixtures-broadcasts';
import { renderAdmin } from '../../../test/render';
import { BroadcastComposer } from '../BroadcastComposer';

const api = vi.hoisted(() => ({
  createBroadcast: vi.fn(),
  updateBroadcast: vi.fn(),
  getBroadcastAudience: vi.fn(),
}));
vi.mock('../../../lib/api/broadcasts', async (original) => ({
  ...(await original<typeof import('../../../lib/api/broadcasts')>()),
  ...api,
}));

function fixture(status: AdminBroadcast['status']): AdminBroadcast {
  const found = BROADCAST_FIXTURES.find((one) => one.status === status);
  if (found === undefined) throw new Error('fixture');
  return found;
}

function renderComposer(broadcast: AdminBroadcast | null, role: AdminRole = 'OWNER') {
  return renderAdmin(
    <MemoryRouter>
      <AdminContext.Provider value={meFixture(role, new Date())}>
        <BroadcastComposer broadcast={broadcast} />
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

const textbox = (name: string) => screen.getByRole('textbox', { name });

beforeEach(() => {
  window.sessionStorage.clear();
  api.createBroadcast.mockReset();
  api.updateBroadcast.mockReset();
  api.getBroadcastAudience.mockReset();
  api.getBroadcastAudience.mockImplementation((audience: { kind: string }) =>
    Promise.resolve({ audience, recipientCount: audience.kind === 'buyers' ? 5230 : 18205 }),
  );
});

describe('broadcast compose form', () => {
  it('counts per language and switches to the 1024 caption limit with a picture', async () => {
    // The DONE fixture has a picture; as a draft it is edited like any other.
    const withImage = { ...fixture('DONE'), status: 'DRAFT' as const };
    renderComposer(withImage);
    const length = withImage.textUz.length;
    expect(screen.getByText(`${length} / 1 024`)).toBeInTheDocument();
    fireEvent.change(textbox('Matn (o‘zbekcha)'), { target: { value: 'a'.repeat(1030) } });
    expect(screen.getByText('1 030 / 1 024')).toBeInTheDocument();
    expect(screen.getByText(/Rasm bilan matn 1 024 belgidan oshmasligi kerak/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Rasmni olib tashlash' }));
    expect(screen.getByText('1 030 / 4 096')).toBeInTheDocument();
    expect(screen.queryByText(/Rasm bilan matn 1 024/)).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: 'Ruscha' }));
    expect(textbox('Matn (ruscha)')).toHaveValue(withImage.textRu);
    await screen.findByText('Qabul qiluvchilar: 18 205 kishi');
  });

  it('keeps the button all or nothing and https only', () => {
    renderComposer(fixture('DRAFT'));
    fireEvent.change(textbox('Tugma matni (o‘zbekcha)'), { target: { value: 'Ochish' } });
    fireEvent.blur(textbox('Tugma matni (o‘zbekcha)'));
    expect(screen.getAllByText(/uchala maydonni to‘ldiring/)).toHaveLength(2);
    fireEvent.change(textbox('Tugma matni (ruscha)'), { target: { value: 'Открыть' } });
    fireEvent.change(textbox('Tugma havolasi'), { target: { value: 'http://ggpin.uz' } });
    fireEvent.blur(textbox('Tugma havolasi'));
    expect(screen.getByText(/https:\/\/ bilan boshlanadigan/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Saqlash' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.change(textbox('Tugma havolasi'), { target: { value: 'https://ggpin.uz' } });
    fireEvent.blur(textbox('Tugma havolasi'));
    expect(textbox('Tugma havolasi')).toHaveValue('https://ggpin.uz/');
    expect(screen.queryByText(/https:\/\/ bilan boshlanadigan/)).toBeNull();
  });

  it('shows the live count of the chosen audience, debounced', async () => {
    renderComposer(null);
    await screen.findByText('Qabul qiluvchilar: 18 205 kishi');
    fireEvent.click(screen.getByRole('radio', { name: /Xarid qilganlar/ }));
    expect(screen.getByText('Hisoblanmoqda…')).toBeInTheDocument();
    await screen.findByText('Qabul qiluvchilar: 5 230 kishi');
    fireEvent.click(screen.getByRole('radio', { name: /Faol foydalanuvchilar/ }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Necha kun ichida faol' }), {
      target: { value: '0' },
    });
    expect(screen.getByText('1 dan 365 gacha butun son kiriting')).toBeInTheDocument();
    expect(api.getBroadcastAudience).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'active' }),
      expect.anything(),
    );
  });

  it('creates a draft with the whole body after the confirmation', async () => {
    api.createBroadcast.mockResolvedValue({
      broadcast: fixture('DRAFT'),
      auditId: 'cmaudit00000000000000001',
      applied: true,
    });
    renderComposer(null);
    fireEvent.change(textbox('Matn (o‘zbekcha)'), { target: { value: ' Salom\nDunyo ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Ruscha.*xato bor/ }));
    expect(screen.getByText('Matnni yozing')).toBeInTheDocument();
    fireEvent.change(textbox('Matn (ruscha)'), { target: { value: 'Привет' } });
    fireEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    const dialog = screen.getByRole('dialog', { name: 'Rassilkani yaratish' });
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Saqlash' }));
    await waitFor(() => expect(api.createBroadcast).toHaveBeenCalledTimes(1));
    expect(api.createBroadcast.mock.calls[0]?.[0]).toEqual({
      textUz: 'Salom\nDunyo',
      textRu: 'Привет',
      button: null,
      audience: { kind: 'all' },
      imageSha256: null,
    });
  });

  it('shows the server CAPTION_TOO_LONG refusal in the dialog', async () => {
    api.updateBroadcast.mockRejectedValue(
      new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        details: { fields: [{ path: 'textRu', code: 'CAPTION_TOO_LONG' }] },
        fromServer: true,
      }),
    );
    renderComposer(fixture('DRAFT'));
    fireEvent.change(textbox('Matn (o‘zbekcha)'), { target: { value: 'Yangi matn' } });
    expect(screen.getByText(/Tahrirdan keyin qayta test kerak/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Saqlash' }));
    const dialog = screen.getByRole('dialog', { name: 'Qoralamani saqlash' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Saqlash' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Rasm bilan matn 1024 belgidan oshmasligi kerak',
    );
  });
});
