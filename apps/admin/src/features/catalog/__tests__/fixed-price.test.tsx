import type { AdminPricePreviewResponse, AdminRole } from '@repo/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { requestConfirmation } from '../../../lib/api/confirmations';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { productDetailFixture } from '../../../lib/api/mock/fixtures-catalog';
import { renderAdmin } from '../../../test/render';
import { typeCode } from '../../admins/__tests__/admins-kit';
import { PricePreview } from '../PricePreview';
import { SkuEditDialog } from '../SkuEditDialog';
import { SkuTable } from '../SkuTable';
import { skuDraftOf, skuUpdateChange } from '../sku-form-model';

// D-87 (S6): the fixed price in the SKU table, the preview panel and the SKU dialog's floor gate.
// The preview answer is the server's (mocked here); the browser only shows it.

const api = vi.hoisted(() => ({ getPricePreview: vi.fn() }));
vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  getPricePreview: api.getPricePreview,
}));

vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const REASON = 'Qatʼiy narxni sinash uchun sabab';
/** K15 A-3: a changed price field also needs the owner's step-up code before saving. */
const withCode = () => typeCode(userEvent.setup());

function pubg() {
  const found = productDetailFixture('mkprod000003');
  if (found === undefined) throw new Error('fixture');
  return found;
}

function answer(patch: Partial<AdminPricePreviewResponse>): AdminPricePreviewResponse {
  return {
    costCurrency: 'USDT',
    costMinor: '960000',
    fxRate: { id: 'mkfx000001', pair: 'USDT_UZS', rate: '12650' },
    markupBps: 1200,
    minMarginTiyin: '200000',
    priceTiyin: '1500000',
    marginTiyin: '285600',
    belowMinMargin: false,
    fixedPriceTiyin: '1500000',
    formulaPriceTiyin: '1361200',
    floorTiyin: '1414400',
    priceSource: 'FIXED',
    available: true,
    ...patch,
  };
}

const BELOW = answer({
  priceTiyin: '100000',
  marginTiyin: '-1114400',
  belowMinMargin: true,
  fixedPriceTiyin: '100000',
  available: false,
});

function withRole(role: AdminRole, ui: ReactNode) {
  return renderAdmin(
    <MemoryRouter>
      <AdminContext.Provider value={meFixture(role, new Date())}>{ui}</AdminContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.getPricePreview.mockReset();
  vi.mocked(requestConfirmation).mockReset();
  vi.mocked(requestConfirmation).mockResolvedValue({ challengeId: 'ch_fp', expiresInSec: 180 });
});

describe('PricePreview with a fixed price', () => {
  it('available: formula, fixed, floor, the price in effect with its source; no warning', async () => {
    api.getPricePreview.mockResolvedValue(answer({}));
    withRole('OPERATOR', <PricePreview productId="mkprod000003" skuId="mksku000021" />);
    expect(await screen.findByText('Formula narxi')).toBeInTheDocument();
    expect(screen.getByText('Qatʼiy narx')).toBeInTheDocument();
    expect(
      screen.getByText('Zarar chegarasi (tannarx + mukofotlar + tarmoq to‘lovi + min marja)'),
    ).toBeInTheDocument();
    expect(screen.getByText('Amaldagi narx')).toBeInTheDocument();
    expect(screen.getByText('qatʼiy')).toBeInTheDocument();
    expect(screen.getByText('Marja')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('below the floor: a red warning that the package will not sell', async () => {
    api.getPricePreview.mockResolvedValue(BELOW);
    withRole('OPERATOR', <PricePreview productId="mkprod000003" skuId="mksku000021" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Qatʼiy narx zarar chegarasidan past',
    );
  });

  it('removing the fixed price shows the formula side and no margin of the old price', async () => {
    api.getPricePreview.mockResolvedValue(BELOW);
    withRole(
      'OWNER',
      <PricePreview productId="mkprod000003" skuId="mksku000021" draft={{}} clearsFixed />,
    );
    expect(await screen.findByText('formula')).toBeInTheDocument();
    expect(screen.queryByText('qatʼiy')).toBeNull();
    expect(screen.queryByText('Marja')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('SKU table', () => {
  it('marks a fixed price; OPERATOR sees it but cannot edit', () => {
    withRole(
      'OPERATOR',
      <SkuTable
        product={pubg()}
        selectedId={null}
        onSelect={() => {}}
        canCreate={false}
        canEdit={false}
        canMarkup={false}
      />,
    );
    expect(screen.getByText('qatʼiy')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /tahrirlash/ })).toBeNull();
  });
});

describe('SKU dialog floor gate', () => {
  const PREVIEW_WAIT = { timeout: 3000 };

  function openDialog() {
    const product = pubg();
    const sku = product.skus[1];
    if (sku === undefined) throw new Error('fixture');
    withRole('OWNER', <SkuEditDialog product={product} sku={sku} open onOpenChange={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'SKUʼni tahrirlash' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Sabab/ }), {
      target: { value: REASON },
    });
    return dialog;
  }

  it('a fixed price below the floor saves only after the tick', async () => {
    api.getPricePreview.mockResolvedValue(BELOW);
    const dialog = openDialog();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' }), {
      target: { value: '1 000' },
    });
    // The preview waits for the 300 ms debounce and a query; the default 1 s findBy wait was
    // too short on a loaded CI runner.
    const tick = await within(dialog).findByRole(
      'checkbox',
      { name: 'Bilaman, paket hozircha sotilmaydi' },
      PREVIEW_WAIT,
    );
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    expect(save).toBeDisabled();
    fireEvent.click(tick);
    expect(save).toBeDisabled();
    await withCode();
    expect(save).toBeEnabled();
    // The proposed price was asked for, in tiyin.
    expect(api.getPricePreview.mock.calls.at(-1)?.[3]).toMatchObject({ fixedPriceTiyin: '100000' });
    // A new price asks again.
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' }), {
      target: { value: '900' },
    });
    expect(save).toBeDisabled();
    const again = await within(dialog).findByRole('checkbox', { name: /Bilaman/ }, PREVIEW_WAIT);
    expect(again).not.toBeChecked();
    expect(save).toBeDisabled();
  }, 20_000); // two debounced preview round trips and a step-up code: slow on a loaded CI runner

  it('a fixed price above the floor saves without a tick', async () => {
    api.getPricePreview.mockResolvedValue(answer({}));
    const dialog = openDialog();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' }), {
      target: { value: '15 000' },
    });
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    await withCode();
    await waitFor(() => expect(save).toBeEnabled());
    expect(within(dialog).queryByRole('checkbox', { name: /Bilaman/ })).toBeNull();
  });

  it('a failed preview (not 503) keeps save off while a fixed price is typed', async () => {
    api.getPricePreview.mockRejectedValue(new ApiError({ status: 500, code: 'INTERNAL_ERROR' }));
    const dialog = openDialog();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' }), {
      target: { value: '15 000' },
    });
    // The preview panel says why, with the existing load-error text.
    expect(await within(dialog).findByText('Maʼlumotni yuklab bo‘lmadi')).toBeInTheDocument();
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    expect(save).toBeDisabled();
  });

  it('a 503 preview (no cost yet) does not hold the save', async () => {
    api.getPricePreview.mockRejectedValue(new ApiError({ status: 503, code: 'PRICE_UNAVAILABLE' }));
    const dialog = openDialog();
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' }), {
      target: { value: '15 000' },
    });
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    await withCode();
    await waitFor(() => expect(save).toBeEnabled());
  });

  it('a wrong fixed price keeps save off and names the field', () => {
    api.getPricePreview.mockResolvedValue(answer({}));
    const dialog = openDialog();
    const field = within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' });
    fireEvent.change(field, { target: { value: '15000,50' } });
    fireEvent.blur(field);
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(within(dialog).getByRole('button', { name: 'Saqlash' })).toBeDisabled();
  });
});

describe('SA L-2: a new size of a fixed-price package', () => {
  function fixedSku() {
    const product = pubg();
    const sku = product.skus.find((row) => row.fixedPriceTiyin !== null);
    if (sku === undefined) throw new Error('fixture');
    return { product, sku };
  }

  it('the edit body always restates the fixed price when the quantity changes', () => {
    const { sku } = fixedSku();
    const change = skuUpdateChange(sku, { ...skuDraftOf(sku), quantity: '75' });
    expect(change.fixedPriceToConfirm).toBe(true);
    expect(change.body).toMatchObject({ quantity: 75, fixedPriceTiyin: sku.fixedPriceTiyin });
    const same = skuUpdateChange(sku, { ...skuDraftOf(sku), labelUz: 'Boshqa nom' });
    expect(same.fixedPriceToConfirm).toBe(false);
    expect(same.body).not.toHaveProperty('fixedPriceTiyin');
    const cleared = skuUpdateChange(sku, { ...skuDraftOf(sku), quantity: '75', fixedPrice: '' });
    expect(cleared.body).toMatchObject({ quantity: 75, fixedPriceTiyin: null });
  });

  it('saves only after the owner confirms the price for the new size; clearing it needs no tick', async () => {
    const { product, sku } = fixedSku();
    withRole('OWNER', <SkuEditDialog product={product} sku={sku} open onOpenChange={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'SKUʼni tahrirlash' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Sabab/ }), {
      target: { value: REASON },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Miqdor' }), {
      target: { value: '75' },
    });
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    const tick = within(dialog).getByRole('checkbox', { name: /Miqdor o‘zgardi: qatʼiy narx/ });
    expect(save).toBeDisabled();
    fireEvent.click(tick);
    // A new size of a fixed-price package also needs the code (K15 A-3, review fix 2): the tick
    // alone does not save; the code (bound to the size and the restated price) does.
    expect(save).toBeDisabled();
    await withCode();
    expect(requestConfirmation).toHaveBeenCalledWith({
      action: 'catalog.skuUpdate',
      targetId: sku.id,
      quantity: 75,
      fixedPriceTiyin: sku.fixedPriceTiyin,
    });
    expect(save).toBeEnabled();
    // Another size asks again.
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Miqdor' }), {
      target: { value: '80' },
    });
    expect(save).toBeDisabled();
    // No fixed price for the new size: nothing to confirm.
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' }), {
      target: { value: '' },
    });
    expect(within(dialog).queryByRole('checkbox', { name: /Miqdor o‘zgardi/ })).toBeNull();
    // Removing the fixed price is a price change: it needs the code (K15 A-3), no tick.
    expect(save).toBeDisabled();
    await withCode();
    expect(save).toBeEnabled();
  });
});
