// D-107 (5): switching on a product without an enabled route is refused by the API, and the dialog
// says what to do in Uzbek instead of the general "data was not accepted".
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminContext } from '../../../app/admin-context';
import { ApiError } from '../../../lib/api/errors';
import { meFixture } from '../../../lib/api/mock/fixtures';
import { PRODUCTS } from '../../../lib/api/mock/fixtures-catalog';
import { updateProduct } from '../../../lib/api/writes-catalog';
import { renderAdmin } from '../../../test/render';
import { ProductActiveDialog } from '../ProductActiveDialog';

vi.mock('../../../lib/api/writes-catalog', () => ({ updateProduct: vi.fn() }));

afterEach(() => {
  vi.mocked(updateProduct).mockReset();
  window.sessionStorage.clear();
});

describe('the product switch without an enabled route', { timeout: 30_000 }, () => {
  it('names the reason and the next step, and stays open', async () => {
    const product = PRODUCTS.find((one) => !one.isActive);
    if (product === undefined) throw new Error('fixture');
    vi.mocked(updateProduct).mockRejectedValueOnce(
      new ApiError({
        status: 400,
        code: 'VALIDATION_ERROR',
        fromServer: true,
        details: { fields: [{ path: 'isActive', code: 'ROUTE_REQUIRED' }] },
      }),
    );
    const onOpenChange = vi.fn();
    renderAdmin(
      <AdminContext.Provider value={meFixture('OWNER', new Date('2026-11-24T09:00:00Z'))}>
        <ProductActiveDialog product={product} open onOpenChange={onOpenChange} />
      </AdminContext.Provider>,
    );
    const reason = screen.getByRole('textbox', { name: /Sabab/ });
    fireEvent.change(reason, { target: { value: 'Sotuvni boshlaymiz' } });
    fireEvent.submit(reason.closest('form') ?? document.body);
    expect(await screen.findByText(/Avval yo‘nalishni yoqing/)).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });
});
