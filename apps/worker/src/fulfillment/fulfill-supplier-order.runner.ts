import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { SupplierOrderIdSchema, describeErrorForLog, type OrderStatusReason } from '@repo/shared';
import type {
  PrepareContext,
  PreparedFulfillment,
  SendResult,
} from '../adapters/fulfillment-adapter';
import type { SupplierOrderAdapter } from '../adapters/supplier-orders';
import { toAttemptJson } from './attempt-json';
import type { AttemptRow } from './attempt-rows';
import { AttemptsRepository } from './attempts.repository';
import { FulfillReviewer } from './fulfill-review';
import { FULFILL_TIMING, type FulfillTiming } from './fulfill-tokens';
import type { DriveStep } from './run-step';
import { boundedSupplierCall } from './supplier-call';
import { checkedConfirm, supplierAnswerText, supplierWaitMs } from './supplier-order-rules';
import { SupplierOrderSettler } from './supplier-order-settler';
import { SupplierOrdersRepository, type SendAnswerNote } from './supplier-orders.repository';
import { SUPPLIER_PAUSE_MAX_MS, SupplierPause, doublingMs } from './supplier-pause';

// An order at a supplier WITHOUT an idempotency key (D-108, supplier-orders.ts). Money leaves in one
// place, `sendOnce`, at most once in the life of the order: only for an attempt this run has just
// committed SENDING. Everything after it only reads.
//
//   send answered with an id     -> stored once, followed
//   no id (timeout, 5xx, crash)  -> looked up in the supplier's list: exactly one order that can only
//                                   be ours -> stored, followed; none or several -> NEEDS_REVIEW
//                                   ("not in the list" never means "not sent")
//   supplier: completed          -> DELIVERED
//   supplier: failed / refunded  -> FAILED + refund, the documented final status is the proof
//   supplier: still working      -> a short wait here, then the job waits outside the queue
//   anything else, or too long   -> NEEDS_REVIEW
//
// The one consumer of the queue also pays Stars and Premium, so this runner holds it only for the
// call to `send` and `supplierInlineWaitMs`; a resumed run asks once. An order whose reads fail is
// asked again later and later (its own back-off), and a supplier that answers nobody, or left a
// `send` unclear, is left alone by every order (supplier-pause.ts): neither holds up the queue.

interface Run {
  readonly context: PrepareContext;
  readonly attempt: AttemptRow;
  readonly adapter: SupplierOrderAdapter;
  readonly externalRef: string;
  /** This run sent the order itself: it waits a little for the answer. */
  readonly fresh: boolean;
}

type Facts = Record<string, string | number | boolean>;

interface Backoff {
  readonly failures: number;
  readonly until: number;
}

@Injectable()
export class FulfillSupplierOrderRunner {
  private readonly logger = new Logger(FulfillSupplierOrderRunner.name);
  /** Order id -> its failed reads in a row, while it is followed here. */
  private readonly backoffs = new Map<string, Backoff>();

  constructor(
    private readonly attempts: AttemptsRepository,
    private readonly orders: SupplierOrdersRepository,
    private readonly settler: SupplierOrderSettler,
    private readonly reviewer: FulfillReviewer,
    private readonly pause: SupplierPause,
    @Inject(FULFILL_TIMING) private readonly timing: FulfillTiming,
  ) {}

  /** `prepared` is null for a resumed attempt: it may have been sent, so it is never sent again. */
  async run(
    context: PrepareContext,
    attempt: AttemptRow,
    adapter: SupplierOrderAdapter,
    prepared: PreparedFulfillment | null,
  ): Promise<DriveStep> {
    const externalRef = attempt.externalRef;
    if (externalRef === null) return this.review(context.orderId, attempt, { ref: 'MISSING' });
    const fresh =
      prepared !== null && attempt.status === 'SENDING' && attempt.supplierOrderId === null;
    const run: Run = { context, attempt, adapter, externalRef, fresh };
    if (fresh) return this.sendOnce(run, prepared);
    return attempt.supplierOrderId === null
      ? this.find(run)
      : this.follow(run, attempt.supplierOrderId);
  }

  /** THE payment. Called once per order, right after its SENDING commit, and by nobody else. */
  private async sendOnce(run: Run, prepared: PreparedFulfillment): Promise<DriveStep> {
    const { adapter, context, attempt } = run;
    const orderId = context.orderId;
    let sent: SendResult;
    try {
      sent = await boundedSupplierCall(adapter.supplierOrders.sendTimeoutMs, (signal) =>
        adapter.send(context, prepared, { signal }),
      );
    } catch (error) {
      this.pause.sendUnclear(adapter.code);
      await this.noteSend(run, 'THREW', describeErrorForLog(error));
      return this.find(run);
    }
    // Even a claimed refusal is not the documented final status of an order: a person looks.
    if (sent.status === 'NOT_SENT') return this.review(orderId, attempt, { send: 'NOT_SENT' });
    if (sent.status === 'UNKNOWN') {
      this.pause.sendUnclear(adapter.code);
      await this.noteSend(run, 'UNKNOWN', sent.detail);
      return this.find(run);
    }
    this.pause.answered(adapter.code);
    if (sent.externalRef !== run.externalRef) {
      return this.review(orderId, attempt, { send: 'REF_MISMATCH' });
    }
    const id = SupplierOrderIdSchema.safeParse(sent.supplierOrderId);
    if (!id.success) {
      // No id at all is an answer some suppliers give; one that cannot be an id is worth keeping.
      const given = sent.supplierOrderId;
      if (given !== undefined) await this.noteSend(run, 'BAD_ORDER_ID', String(given));
      return this.find(run);
    }
    const answer =
      sent.response === undefined ? {} : { sendResponse: toAttemptJson(sent.response) };
    return this.bindAndFollow(run, id.data, { send: 'SENT', ...answer });
  }

  /** Why the answer to `send` was unclear: for a person. Losing the note changes nothing. */
  private async noteSend(
    run: Run,
    kind: SendAnswerNote['kind'],
    text: string | undefined,
  ): Promise<void> {
    const orderId = run.context.orderId;
    const detail = supplierAnswerText(text);
    this.logger.error(`order ${orderId}: supplier send unclear (${kind}): ${detail}`);
    try {
      await this.orders.noteSendAnswer(orderId, run.attempt.id, { kind, detail });
    } catch (error) {
      this.logger.warn(`order ${orderId}: send answer not stored: ${describeErrorForLog(error)}`);
    }
  }

  private async bindAndFollow(
    run: Run,
    id: string,
    facts: Parameters<SupplierOrdersRepository['bind']>[3],
  ): Promise<DriveStep> {
    const orderId = run.context.orderId;
    let bound: Awaited<ReturnType<SupplierOrdersRepository['bind']>>;
    try {
      bound = await this.orders.bind(orderId, run.attempt.id, id, facts);
    } catch (error) {
      // The supplier has the order and we could not write its id down: the log keeps it. The retry
      // finds the attempt without an id and looks it up; nothing is sent again.
      this.logger.error(`order ${orderId}: supplier order ${id} was not stored`);
      throw error;
    }
    if (bound === 'BOUND') return this.follow(run, id);
    if (bound === 'TAKEN') return this.review(orderId, run.attempt, { supplierOrderId: 'TAKEN' });
    this.logger.warn(`order ${orderId}: decided elsewhere while its supplier order was named`);
    return 'DONE';
  }

  /** The order was (or may have been) sent and nobody told us its id. */
  private async find(run: Run): Promise<DriveStep> {
    const { adapter, attempt, context } = run;
    const orderId = context.orderId;
    const lookup = adapter.lookup?.bind(adapter);
    if (lookup === undefined) {
      return this.review(orderId, attempt, { lookup: 'UNSUPPORTED' });
    }
    const ageMs = await this.attempts.ageMs(attempt.id);
    const last = ageMs >= this.timing.supplierConfirmTimeoutMs;
    const sentBefore = await this.orders.databaseNow();
    const found = await this.read(run, last, async (signal) => {
      const list = await lookup({ context, sentAfter: attempt.createdAt, sentBefore, signal });
      // Not read to the end is not read.
      if (list.status === 'UNAVAILABLE') throw new Error('the order list could not be read');
      return list;
    });
    if (found === null) return this.waitOrGiveUp(run, ageMs, { lookup: 'UNAVAILABLE' });
    this.answered(run);
    const ids = [...new Set(found.supplierOrderIds)];
    if (!ids.every((id) => SupplierOrderIdSchema.safeParse(id).success)) {
      return this.review(orderId, attempt, { lookup: 'BAD_ID' });
    }
    const taken = await this.orders.takenIds(adapter.code, ids);
    const [only, ...others] = ids.filter((id) => !taken.has(id));
    if (only === undefined && ageMs < this.timing.supplierLookupSettleMs) {
      // The list may lag behind an order created a moment ago.
      return this.waitOrGiveUp(run, ageMs, { lookup: 'NONE' });
    }
    if (only === undefined) return this.review(orderId, attempt, { lookup: 'NONE' });
    if (others.length > 0 || (await this.orders.hasRival(orderId, attempt))) {
      return this.review(orderId, attempt, {
        lookup: 'AMBIGUOUS',
        candidates: others.length + 1,
      });
    }
    this.logger.warn(`order ${orderId}: its supplier order ${only} was found in the list`);
    return this.bindAndFollow(run, only, { send: 'FOUND_IN_LIST' });
  }

  private async follow(run: Run, id: string): Promise<DriveStep> {
    const { adapter, attempt, context } = run;
    const waitUntil = Date.now() + (run.fresh ? this.timing.supplierInlineWaitMs : 0);
    for (;;) {
      const ageMs = await this.attempts.ageMs(attempt.id);
      const last = ageMs >= this.timing.supplierConfirmTimeoutMs;
      // Before the question: the proof says when we asked, never a later time.
      const observedAt = await this.orders.databaseNow();
      const status = await this.read(run, last, async (signal) =>
        checkedConfirm(
          await adapter.confirm(context, run.externalRef, { supplierOrderId: id, signal }),
          id,
        ),
      );
      // An answer nobody understands is no proof that the supplier is back.
      if (status !== null && status.status !== 'UNKNOWN') this.answered(run);
      if (status?.status === 'DELIVERED') {
        return this.settler.delivered(context.orderId, attempt.id, status.response);
      }
      if (status?.status === 'NOT_DELIVERED') {
        const order = { id: context.orderId, attempt, supplierOrderId: id };
        return this.settler.notDelivered(order, status, observedAt);
      }
      if (status !== null && status.status !== 'PENDING') {
        const detail = supplierAnswerText(status.detail);
        return this.review(context.orderId, attempt, {
          confirm: status.status,
          ...(detail === '' ? {} : { detail }),
        });
      }
      if (last || status === null || Date.now() >= waitUntil) {
        return this.waitOrGiveUp(run, ageMs, { confirm: 'TIMEOUT' });
      }
      await sleep(this.timing.pollMs);
    }
  }

  /** One bounded read; null: no answer, or this order or its supplier is left alone for now. */
  private async read<T>(
    run: Run,
    last: boolean,
    call: (signal: AbortSignal) => Promise<T>,
  ): Promise<T | null> {
    const { code, supplierOrders } = run.adapter;
    const orderId = run.context.orderId;
    if (!last && Math.max(this.pause.remainingMs(code), this.backoffMs(orderId)) > 0) return null;
    try {
      return await boundedSupplierCall(supplierOrders.readTimeoutMs, call);
    } catch (error) {
      this.pause.readFailed(code, orderId);
      const failures = (this.backoffs.get(orderId)?.failures ?? 0) + 1;
      const ms = doublingMs(this.timing.supplierReadPauseMs, failures, SUPPLIER_PAUSE_MAX_MS);
      this.backoffs.set(orderId, { failures, until: Date.now() + ms });
      this.logger.warn(`order ${orderId}: supplier read failed: ${describeErrorForLog(error)}`);
      return null;
    }
  }

  private answered(run: Run): void {
    this.pause.answered(run.adapter.code);
    this.backoffs.delete(run.context.orderId);
  }

  private backoffMs(orderId: string): number {
    return Math.max(0, (this.backoffs.get(orderId)?.until ?? 0) - Date.now());
  }

  private async waitOrGiveUp(run: Run, ageMs: number, facts: Facts): Promise<DriveStep> {
    const leftMs = this.timing.supplierConfirmTimeoutMs - ageMs;
    if (leftMs > 0) {
      const waitMs = Math.max(supplierWaitMs(ageMs, leftMs), this.backoffMs(run.context.orderId));
      return { waitMs: Math.min(waitMs, Math.max(1_000, leftMs)) };
    }
    return this.review(run.context.orderId, run.attempt, facts, 'CONFIRM_TIMEOUT');
  }

  private async review(
    orderId: string,
    attempt: AttemptRow,
    facts: Facts,
    reason: OrderStatusReason = 'ADAPTER_ERROR',
  ): Promise<DriveStep> {
    this.backoffs.delete(orderId);
    await this.reviewer.review(orderId, attempt.id, reason, { supplier: facts });
    return 'DONE';
  }
}
