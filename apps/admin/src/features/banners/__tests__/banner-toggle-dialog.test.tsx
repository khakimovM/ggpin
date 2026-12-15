import type { AdminBanner } from '@repo/shared';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { getBanner, updateBanner } from '../../../lib/api/banners';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { BANNER_FIXTURES } from '../../../lib/api/mock/fixtures-banners';
import { pendingAction } from '../../../lib/idempotency';
import { adminActionId } from '../../../lib/idempotency-registry';
import { fill } from '../../../test/fill';
import { renderAdmin } from '../../../test/render';
import { BannerToggleDialog, toggleTargetOf } from '../BannerActionDialogs';

// The list's on/off switch (security audit L-2): PATCH replaces every field, so the body is built
// from the banner as the API has it right before the write, never from the list's cached row.

vi.mock('../../../lib/api/banners', async (original) => ({
  ...(await original<typeof import('../../../lib/api/banners')>()),
  getBanner: vi.fn(),
  updateBanner: vi.fn(),
}));

const REASON = 'Kanal aksiyasi boshlandi';
function channelFixture(): AdminBanner {
  const channel = BANNER_FIXTURES[2];
  if (channel === undefined) throw new Error('fixtures');
  return channel;
}
const CHANNEL = channelFixture();
const SHA = 'e'.repeat(64);

/** The banner as edited in another tab after the list was loaded: new texts, link and picture. */
const NEWER: AdminBanner = {
  ...CHANNEL,
  titleUz: 'Kanalimizga obuna bo‘ling (yangilangan)',
  titleRu: 'Подпишитесь на канал (обновлено)',
  button: { textUz: 'Obuna', textRu: 'Подписаться', href: 'https://t.me/ggpin_news' },
  image: { sha256: SHA, mime: 'image/webp', url: `/media/${SHA}.webp` },
  sortOrder: 5,
};

const asOwner = (ui: React.ReactNode) =>
  renderAdmin(
    <AdminContext.Provider value={meFixture('OWNER', new Date())}>{ui}</AdminContext.Provider>,
  );

afterEach(() => {
  vi.mocked(getBanner).mockReset();
  vi.mocked(updateBanner).mockReset();
});

async function switchOn() {
  const user = userEvent.setup();
  asOwner(<BannerToggleDialog banner={CHANNEL} open onOpenChange={vi.fn()} />);
  await fill(user, screen.getByRole('textbox', { name: /Sabab/ }), REASON);
  await user.click(screen.getByRole('button', { name: 'Yoqish' }));
}

describe('banner on/off switch', () => {
  it('reads the banner fresh and sends it whole: a newer edit and the picture are kept', async () => {
    vi.mocked(getBanner).mockResolvedValue(NEWER);
    vi.mocked(updateBanner).mockResolvedValue({
      banner: { ...NEWER, isActive: true },
      auditId: 'mkaud000001',
      applied: true,
    });
    await switchOn();
    expect(getBanner).toHaveBeenCalledWith(CHANNEL.id);
    expect(updateBanner).toHaveBeenCalledWith(
      CHANNEL.id,
      {
        titleUz: NEWER.titleUz,
        titleRu: NEWER.titleRu,
        textUz: NEWER.textUz,
        textRu: NEWER.textRu,
        button: NEWER.button,
        imageSha256: SHA,
        icon: NEWER.icon,
        theme: NEWER.theme,
        sortOrder: 5,
        isActive: true,
        reason: REASON,
      },
      expect.any(String),
    );
  });

  it('already switched on elsewhere: sends the same state (a no-op), never flips it back', async () => {
    vi.mocked(getBanner).mockResolvedValue({ ...NEWER, isActive: true });
    vi.mocked(updateBanner).mockResolvedValue({
      banner: { ...NEWER, isActive: true },
      auditId: null,
      applied: false,
    });
    await switchOn();
    expect(updateBanner).toHaveBeenCalledWith(
      CHANNEL.id,
      expect.objectContaining({ isActive: true }),
      expect.any(String),
    );
  });

  it('a failed read sends no write and is not an unknown outcome', async () => {
    vi.mocked(getBanner).mockRejectedValue(new TypeError('Failed to fetch'));
    await switchOn();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(updateBanner).not.toHaveBeenCalled();
    const me = meFixture('OWNER', new Date());
    const action = adminActionId(me.admin.id, 'banners.update', toggleTargetOf(CHANNEL.id));
    expect(pendingAction(action)?.unknown).not.toBe(true);
  });

  it('a banner deleted meanwhile: the 404 is shown and nothing is written', async () => {
    vi.mocked(getBanner).mockRejectedValue(
      new ApiError({ status: 404, code: 'NOT_FOUND', fromServer: true }),
    );
    await switchOn();
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(updateBanner).not.toHaveBeenCalled();
  });
});
