// K15 A-3: the package dialog asks for the owner's step-up code exactly where the API does: a
// changed price field, a new size or supplier SKU of a fixed-price package, and EVERY new package
// (SA M-2); bound to the fields sent. A label edit, or a size change of a formula package,
// asks for none. If the API still answers OTP_REQUIRED (this page's package was stale), the code
// step opens instead of the dialog hanging. The API modules are faked.
import { AdminSkuResponseSchema } from '@repo/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { requestConfirmation } from '../../../lib/api/confirmations';
import { ApiError } from '../../../lib/api/errors';
import { productDetailFixture } from '../../../lib/api/mock/fixtures-catalog';
import { createSku, updateSku } from '../../../lib/api/writes-catalog';
import { asOwner, typeCode } from '../../admins/__tests__/admins-kit';
import { SkuEditDialog } from '../SkuEditDialog';
import { skuCreateConfirmation, skuUpdateConfirmation } from '../sku-price-confirmation';

const api = vi.hoisted(() => ({ getPricePreview: vi.fn() }));
vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  getPricePreview: api.getPricePreview,
}));
vi.mock('../../../lib/api/writes-catalog', async (original) => ({
  ...(await original<typeof import('../../../lib/api/writes-catalog')>()),
  updateSku: vi.fn(),
  createSku: vi.fn(),
}));
vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const REASON = 'Narxni egasi bilan kelishdik';

function pubg() {
  const product = productDetailFixture('mkprod000003');
  const fixed = product?.skus[0];
  const formula = product?.skus[1];
  if (product === undefined || fixed === undefined || formula === undefined) {
    throw new Error('fixture');
  }
  return { product, fixed, formula };
}

beforeEach(() => {
  api.getPricePreview.mockRejectedValue(new Error('no preview in this test'));
  vi.mocked(requestConfirmation).mockResolvedValue({ challengeId: 'ch_sku', expiresInSec: 180 });
});
afterEach(() => {
  vi.mocked(updateSku).mockReset();
  vi.mocked(createSku).mockReset();
  vi.mocked(requestConfirmation).mockReset();
});

describe('skuUpdateConfirmation / skuCreateConfirmation', () => {
  it('a price change binds every sent bound field; no change, no code', () => {
    const { formula } = pubg();
    expect(skuUpdateConfirmation(formula, { labelUz: 'X' })).toBeNull();
    expect(
      skuUpdateConfirmation(formula, { markupBps: formula.markupBps, quantity: 5 }),
    ).toBeNull();
    expect(skuUpdateConfirmation(formula, { supplierSku: 'S-9' })).toBeNull();
    expect(
      skuUpdateConfirmation(formula, { markupBps: formula.markupBps + 1, quantity: 5 }),
    ).toEqual({
      action: 'catalog.skuUpdate',
      targetId: formula.id,
      markupBps: formula.markupBps + 1,
      quantity: 5,
    });
  });

  it('a fixed-price package: a new size or supplier SKU needs the code', () => {
    const { fixed } = pubg();
    const restated = { quantity: fixed.quantity + 5, fixedPriceTiyin: fixed.fixedPriceTiyin };
    expect(skuUpdateConfirmation(fixed, restated)).toEqual({
      action: 'catalog.skuUpdate',
      targetId: fixed.id,
      ...restated,
    });
    expect(skuUpdateConfirmation(fixed, { supplierSku: 'OTHER' })).toMatchObject({
      supplierSku: 'OTHER',
    });
    expect(skuUpdateConfirmation(fixed, { fixedPriceTiyin: fixed.fixedPriceTiyin })).toBeNull();
  });

  it('force (the API said OTP_REQUIRED): the code for what is sent', () => {
    const { formula } = pubg();
    expect(skuUpdateConfirmation(formula, { quantity: 5 }, true)).toEqual({
      action: 'catalog.skuUpdate',
      targetId: formula.id,
      quantity: 5,
    });
    expect(skuUpdateConfirmation(formula, { labelUz: 'X' }, true)).toBeNull();
  });

  it('a new package: a code only with a fixed price', () => {
    const base = {
      labelUz: 'a',
      labelRu: 'b',
      quantity: 75,
      markupBps: 1200,
      minMarginTiyin: '0',
      isActive: true,
      sort: 1,
    };
    // SA M-2: a formula package needs the code too; every create field is bound, reason/otp not.
    expect(skuCreateConfirmation('p1', base)).toEqual({
      action: 'catalog.skuCreate',
      targetId: 'p1',
      ...base,
    });
    const priced = { ...base, fixedPriceTiyin: '1500000', supplierSku: null, tab: null };
    expect(
      skuCreateConfirmation('p1', {
        ...priced,
        reason: REASON,
        otp: { challengeId: 'c', code: '1' },
      }),
    ).toEqual({ action: 'catalog.skuCreate', targetId: 'p1', ...priced });
  });
});

describe('SKU dialog: the code step', { timeout: 30_000 }, () => {
  function open(which: 'fixed' | 'formula') {
    const rows = pubg();
    const sku = rows[which];
    asOwner(<SkuEditDialog product={rows.product} sku={sku} open onOpenChange={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'SKUʼni tahrirlash' });
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Sabab/ }), {
      target: { value: REASON },
    });
    const answer = AdminSkuResponseSchema.parse({ sku, auditId: null, applied: false });
    vi.mocked(updateSku).mockResolvedValue(answer);
    return { dialog, sku };
  }

  it('a new markup waits for the code; the PATCH carries it', async () => {
    const user = userEvent.setup();
    const { dialog, sku } = open('formula');
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Ustama/ }), {
      target: { value: '17' },
    });
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    expect(save).toBeDisabled();
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith({
      action: 'catalog.skuUpdate',
      targetId: sku.id,
      markupBps: 1700,
    });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(updateSku).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateSku).mock.calls[0]?.[1]).toEqual({
      markupBps: 1700,
      reason: REASON,
      otp: { challengeId: 'ch_sku', code: '123456' },
    });
  });

  it('a label edit asks for no code and sends none', async () => {
    const user = userEvent.setup();
    const { dialog } = open('formula');
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Nomi (uz)' }), {
      target: { value: 'Yangi nom' },
    });
    expect(within(dialog).queryByRole('button', { name: 'Kodni olish' })).toBeNull();
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(updateSku).toHaveBeenCalledTimes(1));
    expect(vi.mocked(updateSku).mock.calls[0]?.[1]).toEqual({
      labelUz: 'Yangi nom',
      reason: REASON,
    });
    expect(requestConfirmation).not.toHaveBeenCalled();
  });

  it('a new supplier SKU of a fixed-price package asks for the code bound to it', async () => {
    const user = userEvent.setup();
    const { dialog, sku } = open('fixed');
    fireEvent.change(within(dialog).getByRole('textbox', { name: /Ta[ʼ']minotchi/ }), {
      target: { value: 'NEW-SKU' },
    });
    expect(within(dialog).getByRole('button', { name: 'Saqlash' })).toBeDisabled();
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith({
      action: 'catalog.skuUpdate',
      targetId: sku.id,
      supplierSku: 'NEW-SKU',
    });
  });

  it('the API says OTP_REQUIRED (a stale package): the code step opens, the retry carries it', async () => {
    const user = userEvent.setup();
    const { dialog, sku } = open('formula');
    vi.mocked(updateSku).mockRejectedValueOnce(
      new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        fromServer: true,
        details: { fields: [{ path: 'otp', code: 'OTP_REQUIRED' }] },
      }),
    );
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Miqdor' }), {
      target: { value: '75' },
    });
    const save = within(dialog).getByRole('button', { name: 'Saqlash' });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(updateSku).toHaveBeenCalledTimes(1));
    expect(await within(dialog).findByRole('button', { name: 'Kodni olish' })).toBeInTheDocument();
    expect(save).toBeDisabled();
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith({
      action: 'catalog.skuUpdate',
      targetId: sku.id,
      quantity: 75,
    });
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(updateSku).toHaveBeenCalledTimes(2));
    expect(vi.mocked(updateSku).mock.calls[1]?.[1]).toMatchObject({
      quantity: 75,
      otp: { challengeId: 'ch_sku', code: '123456' },
    });
  });

  it('a new package with a fixed price asks for the code bound to it; the POST carries it', async () => {
    const user = userEvent.setup();
    const { product, fixed } = pubg();
    asOwner(<SkuEditDialog product={product} sku={null} open onOpenChange={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Yangi SKU' });
    const type = (name: string | RegExp, value: string) =>
      fireEvent.change(within(dialog).getByRole('textbox', { name }), { target: { value } });
    type(/Sabab/, REASON);
    type('Nomi (uz)', '75 UC');
    type('Nomi (ru)', '75 UC');
    type('Miqdor', '75');
    type(/Ustama/, '12');
    type('Qatʼiy narx', '15 000');
    vi.mocked(createSku).mockResolvedValue(
      AdminSkuResponseSchema.parse({ sku: fixed, auditId: null, applied: true }),
    );
    const save = within(dialog).getByRole('button', { name: /Qo‘shish|Saqlash/ });
    expect(save).toBeDisabled();
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'catalog.skuCreate',
        targetId: product.id,
        labelUz: '75 UC',
        quantity: 75,
        fixedPriceTiyin: '1500000',
        markupBps: 1200,
        minMarginTiyin: '0',
      }),
    );
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(createSku).toHaveBeenCalledTimes(1));
    const sent = vi.mocked(createSku).mock.calls[0]?.[1];
    expect(sent).toMatchObject({
      fixedPriceTiyin: '1500000',
      otp: { challengeId: 'ch_sku', code: '123456' },
    });
    // The code is bound to exactly what the POST sends (without reason and otp).
    const { reason: _reason, otp: _otp, ...fields } = sent ?? {};
    expect(requestConfirmation).toHaveBeenCalledWith({
      action: 'catalog.skuCreate',
      targetId: product.id,
      ...fields,
    });
  });

  it('a new formula package (no fixed price) asks for the code too (SA M-2)', async () => {
    const user = userEvent.setup();
    const { product, formula } = pubg();
    asOwner(<SkuEditDialog product={product} sku={null} open onOpenChange={() => {}} />);
    const dialog = screen.getByRole('dialog', { name: 'Yangi SKU' });
    const type = (name: string | RegExp, value: string) =>
      fireEvent.change(within(dialog).getByRole('textbox', { name }), { target: { value } });
    type(/Sabab/, REASON);
    type('Nomi (uz)', '80 UC');
    type('Nomi (ru)', '80 UC');
    type('Miqdor', '80');
    type(/Ustama/, '0');
    vi.mocked(createSku).mockResolvedValue(
      AdminSkuResponseSchema.parse({ sku: formula, auditId: null, applied: true }),
    );
    const save = within(dialog).getByRole('button', { name: /Qo‘shish|Saqlash/ });
    expect(save).toBeDisabled();
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'catalog.skuCreate', quantity: 80, markupBps: 0 }),
    );
    await waitFor(() => expect(save).toBeEnabled());
    await user.click(save);
    await waitFor(() => expect(createSku).toHaveBeenCalledTimes(1));
    expect(vi.mocked(createSku).mock.calls[0]?.[1]).toMatchObject({
      quantity: 80,
      otp: { challengeId: 'ch_sku', code: '123456' },
    });
  });
});
