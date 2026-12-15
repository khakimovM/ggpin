import { IdempotencyKeySchema } from '@repo/shared';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { createBanner, deleteBanner, getBanner, updateBanner } from '../../../lib/api/banners';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { BANNER_FIXTURES } from '../../../lib/api/mock/fixtures-banners';
import { fill } from '../../../test/fill';
import { renderAdmin } from '../../../test/render';
import { BannerDeleteDialog } from '../BannerActionDialogs';
import { BannerEditDialog } from '../BannerEditDialog';

vi.mock('../../../lib/api/banners', async (original) => ({
  ...(await original<typeof import('../../../lib/api/banners')>()),
  createBanner: vi.fn(),
  getBanner: vi.fn(),
  updateBanner: vi.fn(),
  deleteBanner: vi.fn(),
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

const REASON = 'Yangi yil aksiyasi uchun banner';
const [REFERRAL] = BANNER_FIXTURES;
if (REFERRAL === undefined) throw new Error('fixtures');

const asOwner = (ui: React.ReactNode) =>
  renderAdmin(
    <AdminContext.Provider value={meFixture('OWNER', new Date())}>{ui}</AdminContext.Provider>,
  );

const refused = (path: string, code: string) =>
  new ApiError({
    status: 400,
    code: 'VALIDATION_ERROR',
    details: { fields: [{ path, code }] },
    fromServer: true,
  });

const answer = (banner = REFERRAL) => ({ banner, auditId: 'mkaud000001', applied: true });

afterEach(() => {
  vi.mocked(createBanner).mockReset();
  vi.mocked(getBanner).mockReset();
  vi.mocked(updateBanner).mockReset();
  vi.mocked(deleteBanner).mockReset();
});

async function fillNew(user: ReturnType<typeof userEvent.setup>) {
  await fill(user, screen.getByRole('textbox', { name: 'Sarlavha (o‘zbekcha)' }), 'Yangi aksiya');
  await fill(user, screen.getByRole('textbox', { name: 'Sarlavha (ruscha)' }), 'Новая акция');
}

describe('new banner', { timeout: 30_000 }, () => {
  it('save stays off until both titles are there; the preview follows the fields in uz and ru', async () => {
    const user = userEvent.setup();
    vi.mocked(createBanner).mockResolvedValue(answer());
    const onOpenChange = vi.fn();
    asOwner(<BannerEditDialog banner={null} nextSort={40} open onOpenChange={onOpenChange} />);
    const dialog = screen.getByRole('dialog', { name: 'Yangi banner' });
    const preview = within(dialog).getByRole('region', { name: 'Saytdagi ko‘rinishi' });
    expect(within(preview).getByText('Banner sarlavhasi')).toBeInTheDocument();
    expect(within(dialog).getByText(/ikkala sarlavhani to‘ldiring/)).toBeInTheDocument();
    await fillNew(user);
    await fill(user, screen.getByRole('textbox', { name: /Sabab/ }), REASON);
    expect(within(preview).getByText('Yangi aksiya')).toBeInTheDocument();
    await user.click(within(preview).getByRole('radio', { name: 'Ruscha' }));
    expect(within(preview).getByText('Новая акция')).toBeInTheDocument();
    await user.click(screen.getByRole('radio', { name: 'Binafsha (Premium)' }));
    await user.click(screen.getByRole('radio', { name: 'Belgisiz' }));
    await user.click(screen.getByRole('switch', { name: 'Saytda ko‘rsatish' }));
    await user.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(createBanner).toHaveBeenCalledTimes(1);
    const [body, key] = vi.mocked(createBanner).mock.calls[0] ?? [];
    expect(body).toEqual({
      titleUz: 'Yangi aksiya',
      titleRu: 'Новая акция',
      textUz: null,
      textRu: null,
      button: null,
      imageSha256: null,
      icon: null,
      theme: 'premium',
      sortOrder: 40,
      isActive: false,
      reason: REASON,
    });
    expect(IdempotencyKeySchema.safeParse(key).success).toBe(true);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('the link is checked inline like the shared schema; the button needs all three fields', async () => {
    const user = userEvent.setup();
    asOwner(<BannerEditDialog banner={null} nextSort={0} open onOpenChange={vi.fn()} />);
    await fillNew(user);
    await fill(user, screen.getByRole('textbox', { name: 'Tugma matni (o‘zbekcha)' }), 'Ochish');
    await user.tab();
    expect(screen.getAllByText(/uchala maydonni to‘ldiring/)).toHaveLength(2);
    await fill(user, screen.getByRole('textbox', { name: 'Tugma matni (ruscha)' }), 'Открыть');
    const href = screen.getByRole('textbox', { name: 'Tugma havolasi' });
    await fill(user, href, '//evil.example');
    await user.tab();
    expect(screen.getByText(/Boshqa saytlarga havola qo‘yib bo‘lmaydi/)).toBeInTheDocument();
    expect(screen.getByText(/https:\/\/ggpin\.uz yoki uning subdomeni/)).toBeInTheDocument();
    expect(href).toHaveAttribute('aria-invalid', 'true');
    // Audit M-1: a look-alike of the brand's domain is another site.
    await user.clear(href);
    await fill(user, href, 'https://ggpin.uz.evil.com/');
    await user.tab();
    expect(href).toHaveAttribute('aria-invalid', 'true');
    await user.clear(href);
    await fill(user, href, 'https://t.me/telegram');
    await user.tab();
    expect(href).toHaveAttribute('aria-invalid', 'false');
    const preview = screen.getByRole('region', { name: 'Saytdagi ko‘rinishi' });
    expect(within(preview).getByText('Ochish')).toBeInTheDocument();
    expect(within(preview).queryByRole('link')).toBeNull();
  });

  it.each([
    ['banner', 'BANNER_LIMIT', /Bannerlar soni chegarada \(20 ta\)/],
    ['imageSha256', 'MEDIA_NOT_FOUND', /Bu rasm serverda topilmadi/],
  ])('a %s refusal (%s) is told in Uzbek and the dialog stays', async (path, code, text) => {
    const user = userEvent.setup();
    vi.mocked(createBanner).mockRejectedValue(refused(path, code));
    const onOpenChange = vi.fn();
    asOwner(<BannerEditDialog banner={null} nextSort={0} open onOpenChange={onOpenChange} />);
    await fillNew(user);
    await fill(user, screen.getByRole('textbox', { name: /Sabab/ }), REASON);
    await user.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(text);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});

describe('edit, switch and delete', { timeout: 30_000 }, () => {
  it('edit starts from the banner as the API has it now and sends every field', async () => {
    const user = userEvent.setup();
    // Another tab changed the text after the list was loaded: the editor starts from that.
    const fresh = { ...REFERRAL, textUz: 'Boshqa oynada yangilangan', textRu: 'Обновлено' };
    vi.mocked(getBanner).mockResolvedValue(fresh);
    vi.mocked(updateBanner).mockResolvedValue(answer());
    asOwner(<BannerEditDialog banner={REFERRAL} nextSort={40} open onOpenChange={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('Banner hozirgi holatida yuklanmoqda…');
    expect(await screen.findByRole('textbox', { name: 'Tugma havolasi' })).toHaveValue(
      '/store/profile',
    );
    expect(getBanner).toHaveBeenCalledWith(REFERRAL.id, expect.anything());
    expect(screen.getByRole('radio', { name: '«1%» (referal)' })).toBeChecked();
    const order = screen.getByRole('textbox', { name: 'Tartib raqami' });
    await user.clear(order);
    await fill(user, order, '5');
    await fill(user, screen.getByRole('textbox', { name: /Sabab/ }), REASON);
    await user.click(screen.getByRole('button', { name: 'Saqlash' }));
    expect(updateBanner).toHaveBeenCalledWith(
      REFERRAL.id,
      expect.objectContaining({
        sortOrder: 5,
        icon: 'percent',
        button: REFERRAL.button,
        textUz: 'Boshqa oynada yangilangan',
        textRu: 'Обновлено',
        reason: REASON,
      }),
      expect.any(String),
    );
  });

  it('delete asks for a reason and sends only it', async () => {
    const user = userEvent.setup();
    vi.mocked(deleteBanner).mockResolvedValue({ id: REFERRAL.id, auditId: 'a1', applied: true });
    asOwner(<BannerDeleteDialog banner={REFERRAL} open onOpenChange={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Bannerni o‘chirish' });
    expect(within(dialog).getByText(/Buni qaytarib bo‘lmaydi/)).toBeInTheDocument();
    const submit = within(dialog).getByRole('button', { name: 'O‘chirish' });
    expect(submit).toBeDisabled();
    await fill(user, screen.getByRole('textbox', { name: /Sabab/ }), REASON);
    await user.click(submit);
    expect(deleteBanner).toHaveBeenCalledWith(REFERRAL.id, { reason: REASON }, expect.any(String));
  });
});
