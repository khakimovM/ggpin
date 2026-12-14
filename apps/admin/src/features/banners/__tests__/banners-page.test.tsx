import { BANNER_MAX_COUNT, type AdminRole } from '@repo/shared';
import { fireEvent, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { BANNER_FIXTURES } from '../../../lib/api/mock/fixtures-banners';
import { renderAdmin } from '../../../test/render';
import { BannersPage } from '../BannersPage';

const api = vi.hoisted(() => ({ listBanners: vi.fn() }));
vi.mock('../../../lib/api/banners', async (original) => ({
  ...(await original<typeof import('../../../lib/api/banners')>()),
  ...api,
}));

function renderPage(role: AdminRole = 'OWNER') {
  return renderAdmin(
    <MemoryRouter initialEntries={['/banners']}>
      <AdminContext.Provider value={meFixture(role, new Date())}>
        <BannersPage />
      </AdminContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.listBanners.mockReset();
});

describe('banners list: the four states', () => {
  it('loading: a skeleton while the list is out', () => {
    api.listBanners.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByRole('status')).toHaveTextContent('Yuklanmoqda…');
  });

  it('error: one line and «Qayta urinish», which asks again', async () => {
    api.listBanners.mockRejectedValueOnce(
      new ApiError({ status: 500, code: 'INTERNAL_ERROR', fromServer: true }),
    );
    api.listBanners.mockResolvedValueOnce(BANNER_FIXTURES);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Qayta urinish' }));
    expect(await screen.findByText(/Do‘stlaringizni taklif qiling/)).toBeInTheDocument();
  });

  it('empty: says the site shows no strip, and offers «Yangi banner» to OWNER', async () => {
    api.listBanners.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('Bannerlar hali yo‘q')).toBeInTheDocument();
    expect(screen.getByText(/saytda bannerlar qatori ko‘rinmaydi/)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Yangi banner' })).toHaveLength(2);
  });

  it('data: in the store order, with the colour in words, the state and the link', async () => {
    api.listBanners.mockResolvedValue([...BANNER_FIXTURES].reverse());
    renderPage();
    await screen.findByText(/Do‘stlaringizni taklif qiling/);
    const table = screen.getByRole('table', { name: 'Bannerlar' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getAllByRole('cell')[0]?.textContent)).toEqual([
      '10',
      '20',
      '30',
    ]);
    const [referral, , channel] = rows;
    if (referral === undefined || channel === undefined) throw new Error('rows');
    expect(within(referral).getByRole('img', { name: /Ko‘k \(asosiy\)/ })).toBeInTheDocument();
    expect(within(referral).getByText('Faol')).toBeInTheDocument();
    expect(within(referral).getByText('/store/profile')).toBeInTheDocument();
    expect(within(channel).getByText('O‘chirilgan')).toBeInTheDocument();
    expect(within(channel).getByRole('button', { name: /^Yoqish:/ })).toBeInTheDocument();
    expect(screen.getByText('Jami 3 / 20 · faol: 2')).toBeInTheDocument();
  });
});

describe('banners list: a stored link the rule refuses (PR #73 review)', () => {
  it('the list still loads and that row says its link must be fixed', async () => {
    const [first, ...rest] = BANNER_FIXTURES;
    if (first === undefined) throw new Error('fixtures');
    const legacy = {
      ...first,
      button: { textUz: 'Ochish', textRu: 'Открыть', href: 'https://example.com/' },
    };
    api.listBanners.mockResolvedValue([legacy, ...rest]);
    renderPage();
    await screen.findByText('https://example.com/');
    expect(screen.getAllByText('Havola qoidaga mos emas — tahrirlab tuzating')).toHaveLength(1);
  });
});

describe('banners list by role (UX only; the API decides)', () => {
  it.each<AdminRole>(['OPERATOR', 'SUPPORT'])('%s reads without any write button', async (role) => {
    api.listBanners.mockResolvedValue(BANNER_FIXTURES);
    renderPage(role);
    await screen.findAllByText(/Do‘stlaringizni taklif qiling/);
    expect(screen.getByText(/Faqat ko‘rish: bannerlarni faqat OWNER/)).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Yangi banner|Tahrirlash|Yoqish|O‘chirish/ }),
    ).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Amallar' })).toBeNull();
  });

  it('OWNER at the limit: «Yangi banner» is disabled and the reason is said', async () => {
    const many = Array.from({ length: BANNER_MAX_COUNT }, (_, index) => ({
      ...BANNER_FIXTURES[0],
      id: `mkbnr${String(index).padStart(6, '0')}`,
      sortOrder: index,
    }));
    api.listBanners.mockResolvedValue(many);
    renderPage();
    await screen.findAllByText(/Do‘stlaringizni taklif qiling/);
    expect(screen.getByRole('button', { name: 'Yangi banner' })).toBeDisabled();
    expect(screen.getByText(/Bannerlar soni chegarada \(20 ta\)/)).toBeInTheDocument();
  });

  it('OWNER: each row action opens its own dialog', async () => {
    api.listBanners.mockResolvedValue(BANNER_FIXTURES);
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: /^O‘chirish: «Do‘stlaringizni/ }));
    expect(await screen.findByRole('dialog', { name: 'Bannerni o‘chirish' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Bekor' }));
    fireEvent.click(screen.getByRole('button', { name: /^O‘chirib qo‘yish: «Do‘stlaringizni/ }));
    expect(
      await screen.findByRole('dialog', { name: 'Bannerni o‘chirib qo‘yish' }),
    ).toBeInTheDocument();
  });
});
