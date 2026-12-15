'use client';

import type { CatalogProductDetail } from '@repo/shared';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect } from 'react';
import { useProductUiStore } from '../../stores/product-ui-store';
import { useBackInterceptor } from '../../telegram/use-back-button';
import { useMe } from '../auth/use-me';
import { CheckoutFlow } from '../checkout/CheckoutFlow';
import { HowToFindSheet } from './HowToFindSheet';
import { OrderSummary } from './OrderSummary';
import { PackageSection } from './PackageSection';
import { PriceBar } from './PriceBar';
import { RecipientForm } from './RecipientForm';
import type { RecipientFormSpec } from './recipient-form-spec';
import { usePurchase } from './use-purchase';
import { useRecipientText } from './use-recipient-text';
import { useSelectionLabel } from './use-selection-label';

// Store.dc.html purchase panel, from 768 px: the recipient, the package and the summary are one
// card with hairlines between them (and the summary a quiet box) instead of three cards. Written
// as selectors on the wrapper so the Mini App, which keeps the three cards, shares the sections.
const WEB_PANEL = [
  'flex flex-col gap-4',
  'md:gap-3.5 md:rounded-[24px] md:border md:border-border md:bg-card md:p-5 md:shadow-md',
  'md:[&>section[aria-labelledby]]:rounded-none md:[&>section[aria-labelledby]]:border-0 md:[&>section[aria-labelledby]]:bg-transparent md:[&>section[aria-labelledby]]:p-0',
  'md:[&>section[aria-labelledby]+section[aria-labelledby]]:border-t md:[&>section[aria-labelledby]+section[aria-labelledby]]:pt-3.5',
  'md:[&>section[aria-label]]:rounded-2xl md:[&>section[aria-label]]:border-0 md:[&>section[aria-label]]:bg-muted md:[&>section[aria-label]]:p-3.5',
].join(' ');

export interface PurchaseViewProps {
  variant: 'tg' | 'web';
  product: CatalogProductDetail;
  form: RecipientFormSpec;
}

/**
 * Everything the visitor fills in before paying, in the order the design gives it: recipient,
 * package or quantity, summary, and the buy action. Mounted once per product (the screen keys
 * it by id), so the recipient and the choice never leak from one product to another.
 */
export function PurchaseView({ variant, product, form }: PurchaseViewProps) {
  const purchase = usePurchase(product);
  const me = useMe();
  const { selectedSku, customQty, openSheet } = useProductUiStore();
  const { selectSku, setCustomQty, setSheet, reset } = useProductUiStore.getState();
  useEffect(() => {
    reset();
    return reset;
  }, [reset, product.id]);

  const help = product.help !== null && product.help.trim() !== '' ? product.help : null;
  const closeSheet = useCallback(() => setSheet(null), [setSheet]);
  // In the Mini App the native BackButton closes the sheet before it leaves the page.
  useBackInterceptor(variant === 'tg' && openSheet === 'help', closeSheet);

  const { recipient, selection, quote, totalTiyin, reason } = purchase;
  // The canonical form everywhere (`@aziz_k`), the one the server checked and the order carries.
  const to = useRecipientText(form, recipient.confirmedToken === null ? null : recipient.canonical);
  const game = form.kind === 'game';
  const t = useTranslations('store.product');
  const qtyValue = customQty ?? String(product.minQty ?? '');
  const selectionLabel = useSelectionLabel();
  const found = recipient.state.found;

  return (
    <div className={variant === 'web' ? WEB_PANEL : 'contents'}>
      <RecipientForm
        form={form}
        region={product.regionBadge}
        controls={recipient}
        ownUsername={me.data?.username ?? null}
        hasHelp={help !== null}
        onHelp={() => setSheet('help')}
      />
      <PackageSection
        variant={variant}
        product={product}
        selectedSku={selectedSku}
        customQty={qtyValue}
        onSelectSku={selectSku}
        onQtyChange={setCustomQty}
      />
      <OrderSummary
        product={product}
        selection={selection}
        recipientLabel={to.label}
        recipient={to.value}
        quote={quote.view}
        onRefreshQuote={quote.refresh}
      />
      <PriceBar
        variant={variant}
        totalTiyin={totalTiyin}
        pending={quote.view.status === 'pending'}
        reason={reason}
        onBuy={() => setSheet('checkout')}
        suspended={openSheet === 'checkout'}
      />
      {found !== null && to.handle !== null ? (
        <CheckoutFlow
          variant={variant}
          open={openSheet === 'checkout'}
          onOpenChange={(open) => setSheet(open ? 'checkout' : null)}
          product={product}
          item={`${product.name} · ${selectionLabel(product, selection)}`}
          recipient={
            game ? `${found.displayName} · ${to.handle}` : `${to.handle} · ${found.displayName}`
          }
          quote={quote}
        />
      ) : null}
      {help !== null ? (
        <HowToFindSheet
          open={openSheet === 'help'}
          onOpenChange={(open) => setSheet(open ? 'help' : null)}
          title={game ? t('recipient.game.helpOpen') : t('help.title')}
          help={help}
        />
      ) : null}
    </div>
  );
}
