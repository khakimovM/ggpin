import { fireEvent, screen, within } from '@testing-library/react';
import { productDetailFixture } from '../../../lib/api/mock/fixtures-catalog';
import { asOwner } from '../../admins/__tests__/admins-kit';
import { SkuEditDialog } from '../SkuEditDialog';

// Shared by sku-price-code.test.tsx: the PUBG fixture and the new-package dialog.

/** The PUBG product of the mock catalog with its fixed-price and its formula package. */
export function pubg() {
  const product = productDetailFixture('mkprod000003');
  const fixed = product?.skus[0];
  const formula = product?.skus[1];
  if (product === undefined || fixed === undefined || formula === undefined) {
    throw new Error('fixture');
  }
  return { product, fixed, formula };
}

/** The new-package dialog of `product` and a way to type into its text fields. */
export function openNew(product: ReturnType<typeof pubg>['product']) {
  asOwner(<SkuEditDialog product={product} sku={null} open onOpenChange={() => {}} />);
  const dialog = screen.getByRole('dialog', { name: 'Yangi SKU' });
  const type = (name: string | RegExp, value: string) =>
    fireEvent.change(within(dialog).getByRole('textbox', { name }), { target: { value } });
  return { dialog, type };
}
