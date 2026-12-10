import type { AdminPricePreviewResponse } from '@repo/shared';
import { screen } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { renderAdmin } from '../../../test/render';
import { PricePreview } from '../PricePreview';
import { shownPrice } from '../price-preview-shown';

// Removing a saved fixed price (`clearsFixed`) shows the formula side of an answer that priced
// the saved fixed one. The answer's `available` speaks for the price it priced: a real quote of
// the formula price is 503 over the TON limit, and the limit is hidden behind a fixed price below
// its floor. The panel must never show the formula price as sellable when the answer cannot say so.

const api = vi.hoisted(() => ({ getPricePreview: vi.fn() }));
vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  getPricePreview: api.getPricePreview,
}));

const LIMIT_TEXT = /TON tannarxi bitta buyurtma chegarasidan/;
const FLOOR_TEXT = /Qatʼiy narx zarar chegarasidan past/;
const UNKNOWN_TEXT = /formula narxi sotilishini hozir aniqlab bo‘lmaydi/;
const ABOVE_MIN = 'Minimal marjadan yuqori';
const BELOW_MIN = 'Marja minimaldan past';

function answer(patch: Partial<AdminPricePreviewResponse>): AdminPricePreviewResponse {
  return {
    costCurrency: 'TON',
    costMinor: '12500000',
    fxRate: { id: 'mkfx000002', pair: 'TON_UZS', rate: '40000' },
    markupBps: 1500,
    minMarginTiyin: '0',
    priceTiyin: '575000',
    marginTiyin: '75000',
    belowMinMargin: false,
    fixedPriceTiyin: null,
    formulaPriceTiyin: '575000',
    floorTiyin: '736843',
    priceSource: 'FORMULA',
    available: true,
    ...patch,
  };
}

const fixed = (priceTiyin: string, patch: Partial<AdminPricePreviewResponse> = {}) =>
  answer({ priceSource: 'FIXED', priceTiyin, fixedPriceTiyin: priceTiyin, ...patch });

// The server's answers (available = !belowFloor && within the TON limit).
const FORMULA_OK = answer({});
const FORMULA_OVER = answer({ available: false });
const FIXED_OK = fixed('900000', { marginTiyin: '400000' });
const FIXED_OVER = fixed('900000', { marginTiyin: '400000', available: false });
const FIXED_BELOW = fixed('100000', { marginTiyin: '-400000', available: false });
const FIXED_LOW_MARGIN = fixed('800000', { minMarginTiyin: '400000', belowMinMargin: true });

describe('shownPrice: the saved price (clearsFixed = false)', () => {
  it.each([
    ['formula, normal', FORMULA_OK, { available: true, belowFloor: false, overTonLimit: false }],
    ['formula, over the limit', FORMULA_OVER, { available: false, overTonLimit: true }],
    ['fixed, normal', FIXED_OK, { available: true, belowFloor: false, overTonLimit: false }],
    ['fixed, over the limit', FIXED_OVER, { available: false, overTonLimit: true }],
    ['fixed, below the floor', FIXED_BELOW, { available: false, belowFloor: true }],
    ['fixed, below the min margin', FIXED_LOW_MARGIN, { available: true, belowMinMargin: true }],
  ] as const)('%s: the answer as it is', (_name, preview, expected) => {
    expect(shownPrice(preview, false)).toEqual({
      priceTiyin: preview.priceTiyin,
      source: preview.priceSource,
      fixedPriceTiyin: preview.fixedPriceTiyin,
      marginTiyin: preview.marginTiyin,
      // `available` comes from each row's expectation, which always names it.
      belowFloor: false,
      overTonLimit: false,
      tonLimitUnknown: false,
      belowMinMargin: preview.belowMinMargin,
      ...expected,
    });
  });
});

describe('shownPrice: the saved fixed price is removed (clearsFixed = true)', () => {
  const formulaSide = {
    priceTiyin: '575000',
    source: 'FORMULA',
    fixedPriceTiyin: null,
    marginTiyin: null,
    belowFloor: false,
    belowMinMargin: false,
  };

  it.each([
    ['normal', FIXED_OK],
    // The old fixed price's low margin is not the formula price's.
    ['the old price below the min margin', FIXED_LOW_MARGIN],
  ] as const)('%s: the formula price sells', (_name, preview) => {
    expect(shownPrice(preview, true)).toEqual({
      ...formulaSide,
      available: true,
      overTonLimit: false,
      tonLimitUnknown: false,
    });
  });

  it('over the limit: the formula price is unavailable too (a quote would be 503)', () => {
    expect(shownPrice(FIXED_OVER, true)).toEqual({
      ...formulaSide,
      available: false,
      overTonLimit: true,
      tonLimitUnknown: false,
    });
  });

  it('the old price below its floor: the limit is unknown, so no price is claimed', () => {
    expect(shownPrice(FIXED_BELOW, true)).toEqual({
      ...formulaSide,
      priceTiyin: null,
      available: false,
      overTonLimit: false,
      tonLimitUnknown: true,
    });
  });
});

function asOwner(ui: ReactNode) {
  return renderAdmin(
    <MemoryRouter>
      <AdminContext.Provider value={meFixture('OWNER', new Date())}>{ui}</AdminContext.Provider>
    </MemoryRouter>,
  );
}

const clearing = (
  <PricePreview productId="mkprod000003" skuId="mksku000021" draft={{}} clearsFixed />
);

describe('PricePreview while the fixed price is removed', () => {
  beforeEach(() => {
    api.getPricePreview.mockReset();
  });

  it('normal: the formula price and the margin note', async () => {
    api.getPricePreview.mockResolvedValue(FIXED_OK);
    asOwner(clearing);
    expect(await screen.findByText(ABOVE_MIN)).toBeInTheDocument();
    expect(screen.getAllByText(/^5\s750\s/)).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('over the limit: the limit warning, no "sells" note', async () => {
    api.getPricePreview.mockResolvedValue(FIXED_OVER);
    asOwner(clearing);
    expect(await screen.findByRole('alert')).toHaveTextContent(LIMIT_TEXT);
    expect(screen.queryByText(ABOVE_MIN)).toBeNull();
  });

  it('the old price below its floor: no price in effect, the "unknown" note, no "sells" note', async () => {
    api.getPricePreview.mockResolvedValue(FIXED_BELOW);
    asOwner(clearing);
    expect(await screen.findByText(UNKNOWN_TEXT)).toBeInTheDocument();
    expect(screen.getByText('formula')).toBeInTheDocument();
    // The formula price stays in its own row; the price in effect is not claimed.
    expect(screen.getAllByText(/^5\s750\s/)).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByText(FLOOR_TEXT)).toBeNull();
    expect(screen.queryByText(LIMIT_TEXT)).toBeNull();
    expect(screen.queryByText(ABOVE_MIN)).toBeNull();
    expect(screen.queryByText(BELOW_MIN)).toBeNull();
  });
});
