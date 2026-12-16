import { Inject, Injectable } from '@nestjs/common';
import { failSupplierOrderAndRefund, type Prisma, type RefundOutcome, type Tx } from '@repo/db';
import type { SupplierStatusProof } from '@repo/shared';
import { SUPPLIER_LOOKUP_MAX_SKEW_MS, type KnownSupplierOrder } from '../adapters/supplier-orders';
import { isUniqueViolation } from '../bank-feed/prisma-errors';
import { WORKER_CONFIG, type WorkerConfig } from '../config/config.module';
import { PrismaService } from '../infra/prisma/prisma.service';
import { lockAttempt, lockOrder } from '../ton/ton-row-locks';
import { storedObject } from './attempt-json';
import type { AttemptRow } from './attempt-rows';
import { isLiveAttempt } from './fulfill-steps';
import { fieldsOf } from './order-state.repository';
import { mayBeSameListedPack, maySameRecipient } from './supplier-order-rules';
import { assertSupplierRefundCap } from './supplier-refund-cap';

// The supplier's order id on our attempt (D-108 (3), (4)): written once, never shared, and the only
// ground of an automatic refund. Row locks order -> attempt, as everywhere (docs/06 "Qulf tartibi");
// the SQL guard `ggpin_attempt_supplier_guard` and the unique key have the last word.

export type BindResult =
  /** Stored (now or before) and the order is still PROCESSING: follow it. */
  | 'BOUND'
  /** The id belongs to another attempt, or this attempt already carries another id. */
  | 'TAKEN'
  /** Someone else decided the order meanwhile; the id was stored if the attempt was still open. */
  | 'CLOSED';

/**
 * How far before ours an attempt that is already CLOSED may have been committed and still have its
 * order inside the lookup window: the widest window, and as much again for the time between its
 * commit and its POST. An open one counts at any age: it may send, or have sent, at any moment.
 */
const RIVAL_LOOKBACK_MS = 2 * SUPPLIER_LOOKUP_MAX_SKEW_MS;

/** Who gets the order and the supplier code it was priced for (D-108 (1)). */
const PRICED_RECIPIENT = {
  recipient: true,
  quote: { select: { costSnapshot: { select: { supplierSku: true } } } },
} as const satisfies Prisma.OrderSelect;

/** An unclear answer to `send`, in words: UNKNOWN, a throw, or an order id that is not one. */
export interface SendAnswerNote {
  readonly kind: 'UNKNOWN' | 'THREW' | 'BAD_ORDER_ID';
  readonly detail: string;
}

/** How many of our newest orders with a known id a lookup may check the supplier's list against. */
export const KNOWN_ORDERS_MAX = 50;

type LookupAttempt = Pick<AttemptRow, 'id' | 'adapter' | 'createdAt'>;

@Injectable()
export class SupplierOrdersRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
  ) {}

  /** The database clock, read in a statement of its own (clock_timestamp, whole milliseconds). */
  async databaseNow(): Promise<Date> {
    const rows = await this.prisma.client.$queryRaw<{ ms: string }[]>`
      SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint::text AS "ms"`;
    const ms = Number(rows[0]?.ms);
    if (!Number.isSafeInteger(ms)) throw new Error('the database clock could not be read');
    return new Date(ms);
  }

  /** Stores the id; SENDING becomes SENT. An order already in review keeps its UNKNOWN attempt. */
  async bind(
    orderId: string,
    attemptId: string,
    supplierOrderId: string,
    facts: Prisma.InputJsonObject,
  ): Promise<BindResult> {
    try {
      return await this.prisma.client.$transaction((tx) =>
        this.bindIn(tx, orderId, attemptId, supplierOrderId, facts),
      );
    } catch (error) {
      // UNIQUE (adapter, supplierOrderId): another attempt of this supplier owns the id.
      if (isUniqueViolation(error)) return 'TAKEN';
      throw error;
    }
  }

  private async bindIn(
    tx: Tx,
    orderId: string,
    attemptId: string,
    supplierOrderId: string,
    facts: Prisma.InputJsonObject,
  ): Promise<BindResult> {
    const order = await lockOrder(tx, orderId);
    const attempt = await lockAttempt(tx, attemptId);
    if (order === null || attempt?.orderId !== orderId || !isLiveAttempt(attempt.status)) {
      return 'CLOSED';
    }
    const open = order.status === 'PROCESSING';
    const { supplierOrderId: known } = await tx.fulfillmentAttempt.findUniqueOrThrow({
      where: { id: attemptId },
      select: { supplierOrderId: true },
    });
    if (known !== null && known !== supplierOrderId) return 'TAKEN';
    if (known === null) {
      await tx.fulfillmentAttempt.update({
        where: { id: attemptId },
        data: {
          supplierOrderId,
          ...(open && attempt.status === 'SENDING' ? { status: 'SENT' as const } : {}),
          response: { ...storedObject(attempt.response), ...facts },
        },
      });
    }
    return open ? 'BOUND' : 'CLOSED';
  }

  /** Which of these ids already belong to an attempt of this supplier. */
  async takenIds(adapter: string, ids: readonly string[]): Promise<ReadonlySet<string>> {
    const rows = await this.prisma.client.fulfillmentAttempt.findMany({
      where: { adapter, supplierOrderId: { in: [...ids] } },
      select: { supplierOrderId: true },
    });
    return new Set(rows.flatMap((r) => (r.supplierOrderId === null ? [] : [r.supplierOrderId])));
  }

  /** Our newest orders at this supplier whose id we know (SupplierLookupQuery.known). */
  async knownOrders({ id, adapter }: LookupAttempt): Promise<readonly KnownSupplierOrder[]> {
    const rows = await this.prisma.client.fulfillmentAttempt.findMany({
      where: { adapter, id: { not: id }, supplierOrderId: { not: null } },
      select: { supplierOrderId: true, createdAt: true, order: { select: PRICED_RECIPIENT } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: KNOWN_ORDERS_MAX,
    });
    return rows.flatMap(({ supplierOrderId, createdAt, order }) =>
      supplierOrderId === null
        ? []
        : [
            {
              supplierOrderId,
              supplierSku: order.quote.costSnapshot.supplierSku,
              fields: fieldsOf(order.recipient),
              sentAt: createdAt,
            },
          ],
    );
  }

  /**
   * Another attempt without an id that an order in the supplier's list could just as well belong to:
   * the same supplier, a priced code the list may show as the same pack, a recipient that may be the same account
   * (maySameRecipient: the form values, not our handle), and open at any age or closed around the
   * same time. Then one candidate is still ambiguous: nobody can say whose it is.
   */
  async hasRival(orderId: string, attempt: LookupAttempt): Promise<boolean> {
    const own = await this.prisma.client.order.findUniqueOrThrow({
      where: { id: orderId },
      select: PRICED_RECIPIENT,
    });
    const nameless = await this.prisma.client.fulfillmentAttempt.findMany({
      where: {
        adapter: attempt.adapter,
        id: { not: attempt.id },
        supplierOrderId: null,
        OR: [
          { status: { in: ['SENDING', 'SENT', 'UNKNOWN'] } },
          { createdAt: { gte: new Date(attempt.createdAt.getTime() - RIVAL_LOOKBACK_MS) } },
        ],
      },
      select: { order: { select: PRICED_RECIPIENT } },
    });
    const code = own.quote.costSnapshot.supplierSku;
    const account = fieldsOf(own.recipient);
    return nameless.some(
      ({ order }) =>
        mayBeSameListedPack(order.quote.costSnapshot.supplierSku, code) &&
        maySameRecipient(account, fieldsOf(order.recipient)),
    );
  }

  /**
   * What an unclear `send` said, for the person who will look at the order (secret-free text). Kept
   * on the open attempt under its own key; never part of any decision.
   */
  async noteSendAnswer(orderId: string, attemptId: string, answer: SendAnswerNote): Promise<void> {
    await this.prisma.client.$transaction(async (tx) => {
      await lockOrder(tx, orderId);
      const attempt = await lockAttempt(tx, attemptId);
      if (attempt?.orderId !== orderId || !isLiveAttempt(attempt.status)) return;
      await tx.fulfillmentAttempt.update({
        where: { id: attemptId },
        data: { response: { ...storedObject(attempt.response), sendAnswer: { ...answer } } },
      });
    });
  }

  /**
   * Attempt FAILED with the supplier's answer and order FAILED -> REFUNDED, one transaction. Over
   * a daily cap of such refunds: SupplierRefundCapError, nothing written.
   */
  refund(
    orderId: string,
    proof: SupplierStatusProof,
    response: Prisma.InputJsonObject,
  ): Promise<RefundOutcome> {
    return this.prisma.client.$transaction(async (tx) => {
      const outcome = await failSupplierOrderAndRefund(tx, { orderId, proof, response });
      const max = this.config.SUPPLIER_MAX_AUTO_REFUND_DAILY_MICRO_USDT;
      await assertSupplierRefundCap(tx, { adapter: proof.adapter, orderId }, max);
      return outcome;
    });
  }
}
