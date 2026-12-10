import type { AdminPricePreviewResponse } from '@repo/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { requestConfirmation } from '../../../lib/api/confirmations';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { productDetailFixture } from '../../../lib/api/mock/fixtures-catalog';
import { renderAdmin } from '../../../test/render';
import { PricePreview } from '../PricePreview';
import { SkuEditDialog } from '../SkuEditDialog';
import { shownPrice } from '../price-preview-shown';
import { typeCode } from '../../admins/__tests__/admins-kit';

// K7: a TON cost above CHECKOUT_MAX_TON_NANO is never sold; the API previews its numbers with
// `available: false`, the one flag it also uses for a fixed price below its floor (docs/04). The
// panel names the reason: the floor only for a FIXED price below `floorTiyin`, else the limit.

const api = vi.hoisted(() => ({ getPricePreview: vi.fn() }));
vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  getPricePreview: api.getPricePreview,
}));

vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const LIMIT_TEXT = /TON tannarxi bitta buyurtma chegarasidan/;
const FLOOR_TEXT = /Qatʼiy narx zarar chegarasidan past/;

function answer(patch: Partial<AdminPricePreviewResponse>): AdminPricePreviewResponse {
  return {
    costCurrency: 'TON',
    costMinor: '125000001',
    fxRate: { id: 'mkfx000002', pair: 'TON_UZS', rate: '40000' },
    markupBps: 1500,
    minMarginTiyin: '0',
    priceTiyin: '575000',
    marginTiyin: '75000',
    belowMinMargin: false,
    fixedPriceTiyin: null,
    formulaPriceTiyin: '575000',
    // A formula price may sit under the fixed-price floor (docs/04): not the floor's reason.
    floorTiyin: '736843',
    priceSource: 'FORMULA',
    available: false,
    ...patch,
  };
}

const FIXED_OVER = answer({
  priceSource: 'FIXED',
  priceTiyin: '5000000',
  fixedPriceTiyin: '5000000',
  marginTiyin: '4500000',
});
const FIXED_BELOW = answer({
  priceSource: 'FIXED',
  priceTiyin: '100000',
  fixedPriceTiyin: '100000',
  marginTiyin: '-400000',
});

function asOwner(ui: ReactNode) {
  return renderAdmin(
    <MemoryRouter>
      <AdminContext.Provider value={meFixture('OWNER', new Date())}>{ui}</AdminContext.Provider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.getPricePreview.mockReset();
});

describe('shownPrice: which reason an unavailable answer has', () => {
  it.each([
    [
      'a formula price over the limit',
      answer({}),
      false,
      { belowFloor: false, overTonLimit: true },
    ],
    ['a fixed price over the limit', FIXED_OVER, false, { belowFloor: false, overTonLimit: true }],
    [
      'a fixed price below its floor',
      FIXED_BELOW,
      false,
      { belowFloor: true, overTonLimit: false },
    ],
    ['the formula side over the limit', FIXED_OVER, true, { overTonLimit: true, available: false }],
    ['a sellable answer', answer({ available: true }), false, { available: true }],
  ] as const)('%s', (_name, preview, clearsFixed, expected) => {
    expect(shownPrice(preview, clearsFixed)).toMatchObject(expected);
  });

  it('a fixed price below its floor that is removed: the limit is unknown, no price claimed', () => {
    // `available: false` is the floor's here: it cannot tell whether the cost is over the limit.
    expect(shownPrice(FIXED_BELOW, true)).toMatchObject({
      available: false,
      overTonLimit: false,
      tonLimitUnknown: true,
      priceTiyin: null,
    });
  });
});

describe('PricePreview over the checkout TON limit', () => {
  it('a formula price: the limit warning, not the floor one', async () => {
    api.getPricePreview.mockResolvedValue(answer({}));
    asOwner(<PricePreview productId="mkprod000003" skuId="mksku000021" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(LIMIT_TEXT);
    expect(screen.queryByText(FLOOR_TEXT)).toBeNull();
  });

  it('a fixed price above its floor: the limit warning', async () => {
    api.getPricePreview.mockResolvedValue(FIXED_OVER);
    asOwner(<PricePreview productId="mkprod000003" skuId="mksku000021" />);
    expect(await screen.findByRole('alert')).toHaveTextContent(LIMIT_TEXT);
  });

  it('removing the fixed price keeps the limit warning on the formula side', async () => {
    api.getPricePreview.mockResolvedValue(FIXED_OVER);
    asOwner(<PricePreview productId="mkprod000003" skuId="mksku000021" draft={{}} clearsFixed />);
    expect(await screen.findByRole('alert')).toHaveTextContent(LIMIT_TEXT);
  });
});

describe('SKU dialog over the checkout TON limit', () => {
  it('a typed fixed price saves without the floor tick (no edit lifts the limit)', async () => {
    const user = userEvent.setup();
    vi.mocked(requestConfirmation).mockResolvedValue({ challengeId: 'ch_ton', expiresInSec: 180 });
    api.getPricePreview.mockResolvedValue(FIXED_OVER);
    const product = productDetailFixture('mkprod000003');
    const sku = product?.skus[1];
    if (product === undefined || sku === undefined) throw new Error('fixture');
    asOwner(<SkuEditDialog product={product} sku={sku} open onOpenChange={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'SKUʼni tahrirlash' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Sabab/ }), {
      target: { value: 'TON chegarasini sinash uchun sabab' },
    });
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Qatʼiy narx' }), {
      target: { value: '50 000' },
    });
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    // A new fixed price is a price change: the step-up code first (K15 A-3), never the floor tick.
    await typeCode(user);
    await waitFor(() => expect(save).toBeEnabled());
    expect(within(dialog).queryByRole('checkbox', { name: /Bilaman/ })).toBeNull();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(LIMIT_TEXT);
  });
});
