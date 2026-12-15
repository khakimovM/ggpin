import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { getBanner, updateBanner } from '../../../lib/api/banners';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { BANNER_FIXTURES } from '../../../lib/api/mock/fixtures-banners';
import { renderAdmin } from '../../../test/render';
import { BannerEditDialog } from '../BannerEditDialog';

// The editor opens on the banner as the API has it now (PR #73 review): while that read is out
// nothing can be saved, a failed read offers a retry, a deleted banner is said in words.

vi.mock('../../../lib/api/banners', async (original) => ({
  ...(await original<typeof import('../../../lib/api/banners')>()),
  getBanner: vi.fn(),
  updateBanner: vi.fn(),
}));

// The Radix switch inside a <form> measures itself with ResizeObserver, which jsdom lacks.
beforeAll(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

const [REFERRAL] = BANNER_FIXTURES;
if (REFERRAL === undefined) throw new Error('fixtures');
const banner = REFERRAL;

const open = () =>
  renderAdmin(
    <AdminContext.Provider value={meFixture('OWNER', new Date())}>
      <BannerEditDialog banner={banner} nextSort={40} open onOpenChange={vi.fn()} />
    </AdminContext.Provider>,
  );

afterEach(() => {
  vi.mocked(getBanner).mockReset();
  vi.mocked(updateBanner).mockReset();
});

describe('banner editor: the fresh read', () => {
  it('while loading: a status line, no fields and no save button', () => {
    vi.mocked(getBanner).mockReturnValue(new Promise(() => undefined));
    open();
    expect(screen.getByRole('dialog', { name: 'Bannerni tahrirlash' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Banner hozirgi holatida yuklanmoqda…');
    expect(screen.queryByRole('button', { name: 'Saqlash' })).toBeNull();
  });

  it('a failed read: the error with a retry, which reads again and opens the editor', async () => {
    const user = userEvent.setup();
    vi.mocked(getBanner)
      .mockRejectedValueOnce(
        new ApiError({ status: 500, code: 'INTERNAL_ERROR', fromServer: true }),
      )
      .mockResolvedValueOnce(banner);
    open();
    await user.click(await screen.findByRole('button', { name: 'Qayta urinish' }));
    expect(await screen.findByRole('button', { name: 'Saqlash' })).toBeInTheDocument();
    expect(getBanner).toHaveBeenCalledTimes(2);
    expect(updateBanner).not.toHaveBeenCalled();
  });

  it('a banner deleted meanwhile: said in words, nothing to save', async () => {
    vi.mocked(getBanner).mockRejectedValue(
      new ApiError({ status: 404, code: 'NOT_FOUND', fromServer: true }),
    );
    open();
    expect(await screen.findByRole('alert')).toHaveTextContent(/Bu banner endi yo‘q/);
    expect(screen.queryByRole('button', { name: 'Saqlash' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Qayta urinish' })).toBeNull();
  });

  it('a stored link the rule refuses: the editor shows it as an error and will not save', async () => {
    vi.mocked(getBanner).mockResolvedValue({
      ...banner,
      button: { textUz: 'Ochish', textRu: 'Открыть', href: 'https://example.com/' },
    });
    open();
    const href = await screen.findByRole('textbox', { name: 'Tugma havolasi' });
    expect(href).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('button', { name: 'Saqlash' })).toBeDisabled();
  });
});
