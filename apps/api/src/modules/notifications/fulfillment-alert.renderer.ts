import { Inject, Injectable } from '@nestjs/common';
import {
  FULFILLMENT_ALERT_PARAMS,
  QUEUE_STUCK_AFTER_MS,
  formatMajor,
  isRestoreQuarantined,
  parseWorkerDownRef,
  refIdSubject,
  roundUpToSom,
  shortTonAddress,
  type FulfillmentAlertKind,
  type ResolvedSkuPrice,
} from '@repo/shared';
import { CLOCK, type Clock } from '../../common/clock/clock';
import { AppError } from '../../common/exceptions/app-error';
import { translate, type TranslateParams } from '../../common/i18n/translate';
import { PriceBookService } from '../pricing/price-book.service';
import {
  bounceUnverifiedRefParams,
  groupedHoldRefParams,
  heldReasonText,
} from './held-alert.params';
import { NotifySourcesRepository } from './notify-sources.repository';
import { orderProductText } from './order-notify.renderer';
import { moneyText } from './owner-alert.renderer';
import { supplierAlertParams } from './supplier-alert.params';

type Params = Record<string, string | number>;

/** The one price-book call the renderer makes (unit tests pass a plain fake). */
export type SkuPriceBook = Pick<PriceBookService, 'evaluateUnchecked'>;

type AlertSku = NonNullable<Awaited<ReturnType<NotifySourcesRepository['sku']>>>;

const OWNER_LOCALE = 'uz' as const;
/** Printed for a value that cannot be read: an owner alert is never dropped for a missing row. */
const UNKNOWN = '?';

/**
 * Fulfillment owner alerts (`notify` OWNER_ALERT with a FulfillmentAlertKind, docs/06 "Limitlar va
 * ogohlantirishlar"): Uzbek, sent by the consumer to every partner (D-53). Parameters are read by
 * `refId` and limited to FULFILLMENT_ALERT_PARAMS: the order #, ids, codes, amounts and a
 * SHORTENED wallet address; never a cookie, mnemonic, key, hash or full address (S6 rule).
 *
 * Unlike the bank-feed alerts, a row that cannot be read does not drop the alert: these say money
 * may have left the wallet or fulfillment stopped, so the owner hears it with `?` in the gaps and
 * the raw refId (our own id, from the worker) to look it up.
 *
 * refIds (worker ton-notices, docs/06 "S6 uchun"): needsReview / reviewResolved /
 * heldExpiredRefunded / orderNoPurchase / supplierOrderRefunded / supplierRefundLimit = orderId (an abandoned fulfill-order job:
 * `<orderId>_abandoned`, so the plain id stays free for a later real review); held =
 * `<reason>_<hour>` and tonDailyLimit = the Tashkent day `yyyymmdd` (K6: grouped, about no order;
 * the text adds how many orders are HELD for that reason now);
 * tonBounceUnverified = the hour of the reconciler's look (K4 review 2: grouped, about no row);
 * reconcileGuardRefused = `<orderId>_<step or transferId>` (phase 5 S9); tonLowBalance = the
 * WalletSnapshot; ton* transfer alerts (tonLateConfirmed too) = the TonTransfer; workerDown and bankfeedDown = the outage start; queueStuck =
 * `<jobId>_<first seen ms>` (the job id is the order id, alertRef.queueStuck). Composite refIds are
 * resolved to the order through refIdSubject. fixedPriceBelowFloor / fixedPriceRestored (D-87 (5))
 * = `<skuId>_<UTC day>`: the pack's names now, and (below) its fixed price and loss floor (cost +
 * network fee + minimum margin + the reward reserve, `resolveSkuPrice`) priced NOW by the price book, the quote's own path (`?` when it has no fresh inputs).
 */
@Injectable()
export class FulfillmentAlertRenderer {
  constructor(
    private readonly sources: NotifySourcesRepository,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(PriceBookService) private readonly prices: SkuPriceBook,
  ) {}

  async render(alert: FulfillmentAlertKind, refId: string): Promise<string> {
    const params = await this.params(alert, refId);
    // Exactly the declared placeholders (a test holds both catalogs to the same list).
    const declared: TranslateParams = Object.fromEntries(
      FULFILLMENT_ALERT_PARAMS[alert].map((name) => [name, params[name] ?? UNKNOWN]),
    );
    return translate(OWNER_LOCALE, `alerts.fulfillment.${alert}`, declared);
  }

  /**
   * Owner 2026-12-04 (review M3): no needsReview alert for an order the restore quarantine parked;
   * the owner ran the quarantine and decides each order with the CLI. Its resolution is alerted.
   */
  async silenced(alert: FulfillmentAlertKind, refId: string): Promise<boolean> {
    if (alert === 'fixedPriceBelowFloor' || alert === 'fixedPriceRestored') {
      return this.fixedPriceStale(alert, refId);
    }
    if (alert !== 'needsReview') return false;
    const row = await this.sources.order(refIdSubject(refId) ?? refId);
    return row !== null && isRestoreQuarantined(row);
  }

  /**
   * D-87 review SA L-1: a fixed-price alert no longer true when it is rendered is dropped (the
   * worker judged a moment ago; the owner may have changed the price since, or the cost moved).
   * Judged on the price book's answer NOW: the pack or its fixed price is gone; `below` but the
   * pack covers its floor; `restored` but it is below. No fresh inputs now: `below` is sent (the
   * safe side: the pack is not sold either way), `restored` is dropped.
   */
  private async fixedPriceStale(
    alert: 'fixedPriceBelowFloor' | 'fixedPriceRestored',
    refId: string,
  ): Promise<boolean> {
    const sku = await this.sources.sku(refIdSubject(refId) ?? refId);
    if (sku === null || sku.fixedPriceTiyin === null) return true;
    const resolved = await this.resolvedNow(sku);
    if (resolved === null) return alert === 'fixedPriceRestored';
    return alert === 'fixedPriceBelowFloor' ? !resolved.belowFloor : resolved.belowFloor;
  }

  private async params(alert: FulfillmentAlertKind, refId: string): Promise<Params> {
    switch (alert) {
      case 'needsReview':
      case 'reviewResolved':
      case 'orderNoPurchase':
      case 'reconcileGuardRefused':
      case 'supplierRefundLimit':
        return this.orderParams(refId);
      case 'heldExpiredRefunded':
      case 'supplierOrderRefunded':
        return this.orderParams(refId, { withRefund: true });
      case 'held':
      case 'tonDailyLimit': {
        const { params, reason } = groupedHoldRefParams(alert, refId);
        if (reason === null) return params;
        return { ...params, count: await this.sources.heldCount(reason) };
      }
      case 'fragmentConfirmFailed': {
        // Owner text 2026-12-02: `{order}` is `#<number>` (`#?` when the order cannot be read).
        const params = await this.orderParams(refId);
        return { order: `#${String(params['number'] ?? '?')}` };
      }
      case 'queueStuck': {
        const params = await this.orderParams(refId);
        return { ...params, minutes: QUEUE_STUCK_AFTER_MS / 60_000 };
      }
      case 'tonSeqnoUnmatched':
      case 'tonConsumedUnmatched':
      case 'tonBounced':
      case 'tonWalletBlocked':
      case 'tonWalletCompromised':
      case 'tonWitnessConflict':
      case 'tonBounceWitnessDisagrees':
      case 'tonLateConfirmed':
        // A reminder may carry an episode (`<transferId>_cu_<hour>`, phase 5 S9 audit I-2).
        return this.transferParams(refIdSubject(refId) ?? refId);
      case 'tonLowBalance': {
        const snapshot = await this.sources.walletSnapshot(refId);
        if (snapshot === null) return {};
        return { balance: tonText(snapshot.nanoTon), address: shortTonAddress(snapshot.address) };
      }
      case 'workerDown':
      case 'bankfeedDown': {
        const since = parseWorkerDownRef(refId);
        if (since === null) return {};
        const minutes = Math.floor((this.clock.now().getTime() - since.getTime()) / 60_000);
        return { minutes: Math.max(0, minutes) };
      }
      case 'tonBounceUnverified':
        return bounceUnverifiedRefParams(refId);
      case 'supplierAdapterDown':
      case 'supplierLowBalance':
      case 'supplierTariffExpiring':
        return supplierAlertParams(alert, refId);
      case 'fragmentSessionDead':
      case 'fragmentSessionRestored':
      case 'fragmentAdapterDown':
        return {};
      case 'fixedPriceBelowFloor':
      case 'fixedPriceRestored':
        return this.skuParams(refIdSubject(refId) ?? refId, alert === 'fixedPriceBelowFloor');
    }
  }

  /** The pack's product and label; with `withPrice` its fixed price and floor now (D-87 (5)). */
  private async skuParams(skuId: string, withPrice: boolean): Promise<Params> {
    const sku = await this.sources.sku(skuId);
    if (sku === null) return {};
    const params: Params = { product: sku.product.nameUz, sku: sku.labelUz };
    if (!withPrice) return params;
    if (sku.fixedPriceTiyin !== null) {
      params['price'] = moneyText(sku.fixedPriceTiyin, OWNER_LOCALE);
    }
    const resolved = await this.resolvedNow(sku);
    // The floor is exact to the tiyin; shown rounded UP to a whole so'm, so the figure the owner
    // reads is never below the real floor (a fixed price is whole so'm: this is the least it may be).
    if (resolved !== null) {
      params['floor'] = moneyText(roundUpToSom(resolved.floorTiyin), OWNER_LOCALE);
    }
    return params;
  }

  /**
   * The pack priced now through the quote's own path (its `floorTiyin` is the loss floor: cost +
   * TON fee + minimum margin, kept after the worst-case rewards); null when the price book has no fresh cost or FX rate (PRICE_UNAVAILABLE). A
   * database error is thrown: the consumer retries the job like any other read failure.
   */
  private async resolvedNow(sku: AlertSku): Promise<ResolvedSkuPrice | null> {
    try {
      const { resolved } = await this.prices.evaluateUnchecked({
        product: { id: sku.product.id, allowCustomQty: sku.product.allowCustomQty },
        pricingSku: {
          id: sku.id,
          quantity: sku.quantity,
          markupBps: sku.markupBps,
          minMarginTiyin: sku.minMarginTiyin,
          fixedPriceTiyin: sku.fixedPriceTiyin,
          supplierSku: sku.supplierSku,
        },
        sku: { id: sku.id },
        quantity: sku.quantity,
        now: this.clock.now(),
      });
      return resolved;
    } catch (error) {
      if (error instanceof AppError) return null;
      throw error;
    }
  }

  /**
   * `<orderId>` or `<orderId>_<suffix>`: the order's #, product, reason and status; with
   * `withRefund` also the amount of its REFUND entry (S6 review m3: what reached the wallet, never
   * recomputed from the price; none found: `?`).
   */
  private async orderParams(
    refId: string,
    { withRefund = false }: { readonly withRefund?: boolean } = {},
  ): Promise<Params> {
    const orderId = refIdSubject(refId) ?? refId;
    const params: Params = { ref: orderId };
    const order = await this.sources.order(orderId);
    if (order === null) return params;
    params['number'] = String(order.number);
    params['product'] = orderProductText(order, OWNER_LOCALE);
    params['status'] = order.status;
    params['reason'] = heldReasonText(order.statusReason);
    if (withRefund) {
      const refund = await this.sources.orderRefund(order.id);
      if (refund !== null) params['amount'] = moneyText(refund.amountTiyin, OWNER_LOCALE);
    }
    return params;
  }

  private async transferParams(transferId: string): Promise<Params> {
    const params: Params = { ref: transferId };
    const transfer = await this.sources.tonTransfer(transferId);
    if (transfer === null) return params;
    params['seqno'] = transfer.seqno;
    params['amount'] = tonText(transfer.amountNanoTon);
    params['to'] = shortTonAddress(transfer.toAddress);
    const order = transfer.attempt?.order;
    if (order !== undefined) {
      params['number'] = String(order.number);
      params['status'] = order.status;
    }
    return params;
  }
}

function tonText(nanoTon: bigint): string {
  return translate(OWNER_LOCALE, 'common.money.ton', { amount: formatMajor('TON', nanoTon) });
}
