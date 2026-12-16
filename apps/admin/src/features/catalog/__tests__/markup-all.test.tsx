// «Ustamani hammaga qo‘llash»: one markup for every formula package of a product. What changes is
// said before anything is sent (old → new, the count, the fixed prices left alone), the owner ticks
// the count, and the code and the write carry exactly the packages on the page. The API is faked.
import type { AdminProductDetailResponse, AdminProductMarkupResponse } from '@repo/shared';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestConfirmation } from '../../../lib/api/confirmations';
import { ApiError } from '../../../lib/api/errors';
import { updateProductMarkup } from '../../../lib/api/writes-catalog';
import { asOwner, typeCode } from '../../admins/__tests__/admins-kit';
import { markupPlan } from '../markup-all-model';
import { SkuTable } from '../SkuTable';
import { pubg } from './sku-price-code.kit';

vi.mock('../../../lib/api/writes-catalog', async (original) => ({
  ...(await original<typeof import('../../../lib/api/writes-catalog')>()),
  updateProductMarkup: vi.fn(),
}));
vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const REASON = 'O‘yinlar ustamasi 10 foiz';
const OPEN = 'Ustamani hammaga qo‘llash';
const STALE = /Mahsulot paketlari shu orada o‘zgargan/;
const changed = () => new ApiError({ status: 409, code: 'CATALOG_CHANGED', fromServer: true });

/** Three formula packages (15 %, 15 %, an inactive 20 %) and one with a fixed price. */
function product(): AdminProductDetailResponse {
  const { product: base, fixed, formula } = pubg();
  const add = (id: string, over: object) => ({ ...formula, id, ...over });
  return {
    ...base,
    skus: [
      { ...fixed, markupBps: 900 },
      add('mksku0000a1', { markupBps: 1500, minMarginTiyin: '0' }),
      add('mksku0000a2', { markupBps: 1500 }),
      add('mksku0000a3', { markupBps: 2000, isActive: false }),
    ],
  };
}
const packages = [
  { id: 'mksku0000a1', markupBps: 1500 },
  { id: 'mksku0000a2', markupBps: 1500 },
  { id: 'mksku0000a3', markupBps: 2000 },
];

function answer(over: Partial<AdminProductMarkupResponse> = {}): AdminProductMarkupResponse {
  const counts = { changedCount: 3, unchangedCount: 0, fixedPriceCount: 1 };
  return { product: product(), ...counts, auditId: 'a1', applied: true, ...over };
}

function table(shown: AdminProductDetailResponse, canMarkup = true) {
  return (
    <SkuTable
      product={shown}
      selectedId={null}
      onSelect={() => {}}
      canCreate={canMarkup}
      canEdit={canMarkup}
      canMarkup={canMarkup}
    />
  );
}

function openDialog(shown = product()) {
  asOwner(table(shown));
  fireEvent.click(screen.getByRole('button', { name: OPEN }));
  const dialog = screen.getByRole('dialog', { name: 'Barcha paketlar ustamasi' });
  const box = within(dialog);
  const type = (name: RegExp, value: string) =>
    fireEvent.change(box.getByRole('textbox', { name }), { target: { value } });
  return { dialog, box, type, submit: () => box.getByRole('button', { name: 'Qo‘llash' }) };
}

beforeEach(() => {
  window.sessionStorage.clear();
  vi.mocked(updateProductMarkup).mockReset().mockResolvedValue(answer());
  vi.mocked(requestConfirmation)
    .mockReset()
    .mockResolvedValue({ challengeId: 'ch_markup', expiresInSec: 180 });
});

describe('the button', () => {
  it('shows only to who may use it, and only when a package uses the formula', () => {
    const { unmount } = asOwner(table(product(), false));
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
    unmount();
    const { product: base, fixed } = pubg();
    asOwner(table({ ...base, skus: [fixed] }));
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
    expect(screen.getByRole('button', { name: 'SKU qo‘shish' })).toBeInTheDocument();
  });
});

describe('the dialog', { timeout: 30_000 }, () => {
  it('says what changes, asks for the tick and the code, and sends the packages it showed', async () => {
    const user = userEvent.setup();
    const { box, type, submit } = openDialog();
    expect(box.getByText(/Qatʼiy narxli 1 ta paket o‘zgarmaydi/)).toBeInTheDocument();
    expect(box.queryByRole('button', { name: 'Kodni olish' })).toBeNull();
    type(/Yangi ustama/, '10');
    expect(box.getByText('15% → 10%: 2 ta paket')).toBeInTheDocument();
    expect(box.getByText('20% → 10%: 1 ta paket')).toBeInTheDocument();
    expect(box.getByText(/Shulardan 1 tasi nofaol/)).toBeInTheDocument();
    type(/Sabab/, REASON);
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith({
      action: 'catalog.productMarkup',
      targetId: product().id,
      markupBps: 1000,
      packages,
    });
    expect(submit()).toBeDisabled();
    await user.click(
      box.getByRole('checkbox', { name: '3 ta paket narxi o‘zgarishini tasdiqlayman' }),
    );
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    expect(await screen.findByText('PUBG Mobile: 3 ta paket, ustama 10%')).toBeInTheDocument();
    const [id, body] = vi.mocked(updateProductMarkup).mock.calls[0] ?? [];
    expect(id).toBe(product().id);
    expect(body).toEqual({
      markupBps: 1000,
      packages,
      reason: REASON,
      otp: { challengeId: 'ch_markup', code: '123456' },
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('another percent drops the tick and the code', async () => {
    const user = userEvent.setup();
    const { box, type } = openDialog();
    type(/Yangi ustama/, '10');
    const tick = () => box.getByRole('checkbox');
    await user.click(tick());
    await typeCode(user);
    expect(tick()).toBeChecked();
    type(/Yangi ustama/, '11');
    expect(tick()).not.toBeChecked();
    expect(box.getByRole('button', { name: 'Kodni olish' })).toBeInTheDocument();
  });

  it('a percent that is not one, or one every package has: nothing to send', async () => {
    const same = product();
    same.skus = same.skus.map((sku) => ({ ...sku, markupBps: 1000 }));
    const { box, type, submit } = openDialog(same);
    type(/Yangi ustama/, '101');
    fireEvent.blur(box.getByRole('textbox', { name: /Yangi ustama/ }));
    expect(await box.findByText('Qiymat noto‘g‘ri')).toBeInTheDocument();
    type(/Yangi ustama/, '10');
    expect(box.getByText(/Barcha paketlarda ustama allaqachon 10%/)).toBeInTheDocument();
    expect(box.queryByRole('checkbox')).toBeNull();
    expect(box.queryByRole('button', { name: 'Kodni olish' })).toBeNull();
    expect(submit()).toBeDisabled();
  });

  // In both cases the product on the page is NOT read again yet: the same packages are shown.
  it('a stale page at the code request: said exactly once', async () => {
    const user = userEvent.setup();
    const { box, type } = openDialog();
    type(/Yangi ustama/, '10');
    await user.click(box.getByRole('checkbox'));
    vi.mocked(requestConfirmation).mockRejectedValueOnce(changed());
    await user.click(box.getByRole('button', { name: 'Kodni olish' }));
    expect(await box.findByText(STALE)).toBeInTheDocument();
    expect(box.getAllByRole('alert')).toHaveLength(1);
    expect(box.getByRole('checkbox')).not.toBeChecked();
    // A new code request starts clean.
    await typeCode(user);
    expect(box.queryByText(STALE)).toBeNull();
  });

  it('a stale page at the write: the spent code and the tick are dropped at once', async () => {
    const user = userEvent.setup();
    const { box, type, submit } = openDialog();
    type(/Yangi ustama/, '10');
    type(/Sabab/, REASON);
    await user.click(box.getByRole('checkbox'));
    await typeCode(user);
    vi.mocked(updateProductMarkup).mockRejectedValueOnce(changed());
    await user.click(submit());
    expect(await box.findByText(STALE)).toBeInTheDocument();
    expect(box.getAllByRole('alert')).toHaveLength(1);
    expect(submit()).toBeDisabled();
    expect(box.getByRole('checkbox')).not.toBeChecked();
    // The old digits are gone: a new code is asked for, and the tick alone is not enough.
    expect(box.queryByRole('textbox', { name: 'Kod, 1-raqam' })).toBeNull();
    await user.click(box.getByRole('checkbox'));
    expect(submit()).toBeDisabled();
    await typeCode(user);
    await waitFor(() => expect(submit()).toBeEnabled());
    expect(updateProductMarkup).toHaveBeenCalledTimes(1);
  });

  it('a markup under the rewards cap: a warning with the packages without a margin, not a ban', async () => {
    const user = userEvent.setup();
    const { box, type, submit } = openDialog();
    type(/Yangi ustama/, '5');
    expect(box.queryByText(/zarar bo‘lishi mumkin/)).toBeNull();
    type(/Yangi ustama/, '4,99');
    expect(box.getByText(/Ustama 5% dan past.*zarar bo‘lishi mumkin/)).toHaveTextContent(
      'O‘zgaradigan paketlardan 1 tasida minimal marja 0',
    );
    type(/Sabab/, REASON);
    await user.click(box.getByRole('checkbox'));
    await typeCode(user);
    await waitFor(() => expect(submit()).toBeEnabled());
  });

  it('no formula package is left when the list is read again: said so, nothing to send', async () => {
    let show: (next: AdminProductDetailResponse) => void = () => undefined;
    function Page() {
      const [shown, setShown] = useState(product);
      show = setShown;
      return table(shown);
    }
    asOwner(<Page />);
    fireEvent.click(screen.getByRole('button', { name: OPEN }));
    fireEvent.change(screen.getByRole('textbox', { name: /Yangi ustama/ }), {
      target: { value: '10' },
    });
    const fixedOnly = product();
    act(() => show({ ...fixedOnly, skus: fixedOnly.skus.slice(0, 1) }));
    expect(await screen.findByText(/hisoblanadigan paket qolmagan/)).toBeInTheDocument();
    expect(screen.queryByText(/allaqachon/)).toBeNull();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('the list read again after a stale answer: a new tick and a new code, the notice stays', async () => {
    const user = userEvent.setup();
    const fresh = product();
    fresh.skus = fresh.skus.map((sku) =>
      sku.id === 'mksku0000a1' ? { ...sku, markupBps: 1000 } : sku,
    );
    function Page() {
      const [shown, setShown] = useState(product);
      vi.mocked(requestConfirmation).mockImplementationOnce(() => {
        setShown(fresh);
        return Promise.reject(changed());
      });
      return table(shown);
    }
    asOwner(<Page />);
    await user.click(screen.getByRole('button', { name: OPEN }));
    fireEvent.change(screen.getByRole('textbox', { name: /Yangi ustama/ }), {
      target: { value: '10' },
    });
    await user.click(screen.getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Kodni olish' }));
    // findByRole: one alert only (two would throw).
    expect(await screen.findByRole('alert')).toHaveTextContent(STALE);
    const tick = screen.getByRole('checkbox', {
      name: '2 ta paket narxi o‘zgarishini tasdiqlayman',
    });
    expect(tick).not.toBeChecked();
    expect(screen.getByText('1 ta paketda ustama allaqachon 10%')).toBeInTheDocument();
  });

  it('a wrong code keeps the dialog open and says so', async () => {
    const user = userEvent.setup();
    const { box, type, submit } = openDialog();
    type(/Yangi ustama/, '10');
    type(/Sabab/, REASON);
    await user.click(box.getByRole('checkbox'));
    await typeCode(user);
    const details = { attemptsLeft: 4 };
    vi.mocked(updateProductMarkup).mockRejectedValueOnce(
      new ApiError({ status: 422, code: 'CODE_INVALID', fromServer: true, details }),
    );
    await user.click(submit());
    expect((await box.findAllByText(/4 ta urinish/)).length).toBeGreaterThan(0);
  });
});

it('markupPlan groups the old markups, lowest first, and leaves fixed prices out', () => {
  expect(markupPlan(product().skus, 2000)).toEqual({
    packages,
    groups: [{ fromBps: 1500, count: 2 }],
    changing: 2,
    inactive: 0,
    noMargin: 1,
    same: 1,
    fixed: 1,
  });
  expect(markupPlan(product().skus, 0).groups).toEqual([
    { fromBps: 1500, count: 2 },
    { fromBps: 2000, count: 1 },
  ]);
});
