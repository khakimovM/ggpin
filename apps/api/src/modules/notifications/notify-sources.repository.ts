import { Injectable } from '@nestjs/common';
import { cardTotals, sumBalance, type CardTotals } from '@repo/db';
import {
  BANK_FEED_HEARTBEAT_KEY,
  ORDER_REFUND_AUDIT_ACTION,
  RECONCILE_AUDIT,
  tashkentMonthStart,
  type OrderStatus,
  type OrderStatusReason,
} from '@repo/shared';
import { PrismaService } from '../../infra/prisma/prisma.service';
import { OVERSIZED, readBounded } from '../../infra/redis/bounded-read';
import { RedisService } from '../../infra/redis/redis.service';

const ALL_CARD_STATUSES = ['VERIFYING', 'ACTIVE', 'FULL', 'DRAINING', 'RETIRED'] as const;

// Every database read of the notify consumer: a job carries ids only (notify.ts in shared), and
// the text is built from the rows here. Nothing here writes.
@Injectable()
export class NotifySourcesRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  /** The payment of a TOPUP notification and the addressee (from the Payment row, never the job). */
  payment(id: string) {
    return this.prisma.client.payment.findUnique({
      where: { id },
      select: {
        id: true,
        userId: true,
        amountTiyin: true,
        status: true,
        user: { select: { telegramId: true, locale: true, botBlockedAt: true } },
        bankMessage: { select: { card: { select: { bank: true, last4: true } } } },
      },
    });
  }

  balance(userId: string): Promise<bigint> {
    return sumBalance(this.prisma.client, userId);
  }

  review(id: string) {
    return this.prisma.client.paymentReview.findUnique({
      where: { id },
      select: {
        id: true,
        note: true,
        card: { select: { bank: true, last4: true } },
        bankMessage: { select: { amountTiyin: true, rejectReason: true, last4: true } },
      },
    });
  }

  message(id: string) {
    return this.prisma.client.bankMessage.findUnique({
      where: { id },
      select: { id: true, amountTiyin: true, last4: true, cardId: true },
    });
  }

  card(id: string) {
    return this.prisma.client.topupCard.findUnique({
      where: { id },
      select: { id: true, bank: true, last4: true },
    });
  }

  /** The capacity sums of one card NOW, from the query the allocator and the worker use. */
  async cardTotals(cardId: string, now: Date, holdSec: number): Promise<CardTotals | null> {
    const [totals] = await cardTotals(this.prisma.client, {
      now,
      monthStart: tashkentMonthStart(now),
      statuses: ALL_CARD_STATUSES,
      autoCreditOnly: false,
      holdSec,
      cardId,
    });
    return totals ?? null;
  }

  /**
   * The adminAction alert's row (admin-action-text.ts): `before`/`after` feed the FX_SET detail,
   * and the actor columns plus `after.operator` / `after.adminRole` name who acted (9B-M3).
   */
  auditLog(id: string) {
    return this.prisma.client.auditLog.findUnique({
      where: { id },
      select: { id: true, action: true, actorType: true, actorId: true, before: true, after: true },
    });
  }

  /** The admin an ADMIN audit row names: the name and the current role only. */
  admin(id: string) {
    return this.prisma.client.adminUser.findUnique({
      where: { id },
      select: { name: true, role: true },
    });
  }

  reconcileRun(day: string) {
    return this.prisma.client.auditLog.findFirst({
      where: { ...RECONCILE_AUDIT, targetId: day },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: { after: true },
    });
  }

  /**
   * The order of an ORDER_* notification or a fulfillment alert, and its owner (from the Order row,
   * never the job). Only what the texts print: no price, cost, FX, provider handle or idempotency
   * key (an amount in a text comes from the REFUND entry, orderRefund).
   */
  order(id: string) {
    return this.prisma.client.order.findUnique({
      where: { id },
      select: {
        id: true,
        number: true,
        status: true,
        statusReason: true,
        deliveredAt: true,
        quantity: true,
        // The whole stored recipient JSON is selected (Prisma cannot pick keys inside a Json
        // column), but only its storedRecipientView (name, @username, or a game's id and zone) is ever
        // printed.
        recipient: true,
        product: { select: { nameUz: true, nameRu: true } },
        sku: { select: { labelUz: true, labelRu: true } },
        user: { select: { telegramId: true, locale: true, botBlockedAt: true } },
      },
    });
  }

  /** The automatic (or full admin) refund of an order: `ORDER/<orderId>` REFUND, rules/40. */
  orderRefund(orderId: string) {
    return this.prisma.client.ledgerEntry.findUnique({
      where: { refType_refId_kind: { refType: 'ORDER', refId: orderId, kind: 'REFUND' } },
      select: { amountTiyin: true },
    });
  }

  /** How many orders are HELD for `reason` now (K6: the grouped `held` / `tonDailyLimit` text). */
  heldCount(reason: OrderStatusReason): Promise<number> {
    return this.prisma.client.order.count({ where: { status: 'HELD', statusReason: reason } });
  }

  /**
   * The delivery-reward decision of a REFERRAL_BONUS notice (phase 10 S3): the inviter (from the
   * OrderReward row, never the job), the granted bonus and the order's status now.
   */
  orderReward(orderId: string) {
    return this.prisma.client.orderReward.findUnique({
      where: { orderId },
      select: {
        referralTiyin: true,
        order: { select: { status: true } },
        referrer: { select: { telegramId: true, locale: true, botBlockedAt: true } },
      },
    });
  }

  /**
   * Did the order ever move `from` → `to` (OrderEvent)? REFUNDED is final, so for CANCELLED →
   * REFUNDED this is the same as "the last transition". Existence, not "latest row": the two events
   * of one transaction share a `createdAt`, and the ids carry no order.
   */
  async orderMoved(orderId: string, from: OrderStatus, to: OrderStatus): Promise<boolean> {
    const event = await this.prisma.client.orderEvent.findFirst({
      where: { orderId, from, to },
      select: { id: true },
    });
    return event !== null;
  }

  /**
   * An admin PARTIAL refund of a delivered order: the `ADMIN_ACTION/<auditId>` REFUND entry
   * (rules/40). It must belong to the order's owner, so an audit id of someone else's refund never
   * tells this customer an amount that is not theirs.
   */
  async orderPartialRefund(orderId: string, auditId: string) {
    // The audit row must be the ORDER_REFUND of THIS order, so a job cannot borrow another
    // order's refund (the ledger entry alone only proves the customer, not the order).
    const audit = await this.prisma.client.auditLog.findFirst({
      where: {
        id: auditId,
        targetType: 'Order',
        targetId: orderId,
        action: ORDER_REFUND_AUDIT_ACTION,
      },
      select: { id: true },
    });
    if (audit === null) return null;
    return this.prisma.client.ledgerEntry.findFirst({
      where: {
        refType: 'ADMIN_ACTION',
        refId: auditId,
        kind: 'REFUND',
        user: { orders: { some: { id: orderId } } },
      },
      select: { amountTiyin: true },
    });
  }

  /** A TON transfer of a wallet alert: seqno, amount, destination, its order's # and status. */
  tonTransfer(id: string) {
    return this.prisma.client.tonTransfer.findUnique({
      where: { id },
      select: {
        id: true,
        seqno: true,
        amountNanoTon: true,
        toAddress: true,
        attempt: { select: { order: { select: { id: true, number: true, status: true } } } },
      },
    });
  }

  walletSnapshot(id: string) {
    return this.prisma.client.walletSnapshot.findUnique({
      where: { id },
      select: { id: true, address: true, nanoTon: true },
    });
  }

  /**
   * The pack of a fixed-price alert (D-87 (5)): its names, and what the price book needs to price
   * it now (`FulfillmentAlertRenderer` prints its fixed price and its loss floor (cost + TON fee + minimum margin + the worst-case reward reserve, `fixedPriceFloorTiyin`)).
   */
  sku(id: string) {
    return this.prisma.client.sku.findUnique({
      where: { id },
      select: {
        id: true,
        labelUz: true,
        quantity: true,
        markupBps: true,
        minMarginTiyin: true,
        fixedPriceTiyin: true,
        supplierSku: true,
        product: { select: { id: true, nameUz: true, allowCustomQty: true } },
      },
    });
  }

  /**
   * The listener heartbeat (epoch ms) or null. Read bounded (P11-S6 SA L-7): the bankfeed role
   * writes it, and 64 bytes or more is never an epoch ms, so it reads as none.
   */
  async heartbeat(): Promise<string | null> {
    const value = await readBounded(this.redis.client, BANK_FEED_HEARTBEAT_KEY);
    return value === OVERSIZED ? null : value;
  }
}
