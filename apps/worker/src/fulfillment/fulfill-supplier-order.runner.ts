import { setTimeout as sleep } from 'node:timers/promises';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { SupplierOrderIdSchema, describeErrorForLog, type OrderStatusReason } from '@repo/shared';
import type {
  PrepareContext,
  PreparedFulfillment,
  SendResult,
} from '../adapters/fulfillment-adapter';
import type { SupplierOrderAdapter } from '../adapters/supplier-orders';
import { AdapterRouter } from './adapter-router';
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
import { SupplierPause } from './supplier-pause';
import { SupplierReads } from './supplier-reads';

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
// Game orders run one at a time (fulfill-lanes.ts), so this runner holds its slot only for the call to
// `send` and `supplierInlineWaitMs`; a resumed run asks once. An order whose reads fail is asked
// again later and later (its own back-off), a supplier that answers nobody is asked nothing for a
// while, and one that left a `send` unclear gets no new order (supplier-pause.ts).

/**
 * The purchase follows its SENDING commit within moments. A process that slept in between (a frozen
 * container, a suspended host) may find the order already decided by a person who saw nothing at the
 * supplier: from this age on nothing is sent any more and a person decides.
 */
export const SEND_WITHIN_MS = 60_000;
/** What that person reads in the order's history: here it IS known that nothing went out. */
export const TOO_OLD_NOTE =
  'fulfill: never sent to the supplier, its attempt was too old (TOO_OLD)';

interface Run {
  readonly context: PrepareContext;
  readonly attempt: AttemptRow;
  readonly adapter: SupplierOrderAdapter;
  readonly externalRef: string;
  /** This run sent the order itself: it waits a little for the answer. */
  readonly fresh: boolean;
}

type Facts = Record<string, string | number | boolean>;

@Injectable()
export class FulfillSupplierOrderRunner {
  private readonly logger = new Logger(FulfillSupplierOrderRunner.name);
  private readonly reads: SupplierReads;

  constructor(
    private readonly attempts: AttemptsRepository,
    private readonly orders: SupplierOrdersRepository,
    private readonly settler: SupplierOrderSettler,
    private readonly reviewer: FulfillReviewer,
    private readonly pause: SupplierPause,
    private readonly router: AdapterRouter,
    @Inject(FULFILL_TIMING) private readonly timing: FulfillTiming,
  ) {
    this.reads = new SupplierReads(pause, timing);
  }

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
    // Asked of the database: the clock of a process that slept proves nothing.
    if ((await this.attempts.ageMs(attempt.id)) >= SEND_WITHIN_MS) {
      this.logger.error(`order ${orderId}: its attempt is too old to send, nothing was sent`);
      // Only this run could send it, and did not: an order in the list would be somebody else's.
      const facts = { supplier: { send: 'TOO_OLD' } };
      await this.reviewer.review(orderId, attempt.id, 'ADAPTER_ERROR', facts, TOO_OLD_NOTE);
      return 'DONE';
    }
    let sent: SendResult;
    try {
      sent = await boundedSupplierCall(adapter.supplierOrders.sendTimeoutMs, (signal) =>
        adapter.send(context, prepared, { signal }),
      );
    } catch (error) {
      this.router.forgetHealth(adapter.code);
      this.pause.sendUnclear(adapter.code);
      await this.noteSend(run, 'THREW', describeErrorForLog(error));
      return this.find(run);
    }
    // The adapter may be DOWN from now on (a refused key, refusals in a row): the next order must not be
    // sent on the health it had a moment ago.
    if (sent.status !== 'SENT') this.router.forgetHealth(adapter.code);
    if (sent.status === 'NOT_SENT') {
      this.pause.sendAnswered(adapter.code);
      // Even a claimed refusal is not the documented final status of an order: a person looks.
      const detail = supplierAnswerText(sent.detail);
      return this.review(orderId, attempt, {
        send: 'NOT_SENT',
        ...(detail === '' ? {} : { detail }),
      });
    }
    if (sent.status === 'UNKNOWN') {
      this.pause.sendUnclear(adapter.code);
      await this.noteSend(run, 'UNKNOWN', sent.detail);
      return this.find(run);
    }
    this.pause.sendAnswered(adapter.code);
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
    const known = await this.orders.knownOrders(attempt);
    const found = await this.reads.read(run.adapter, orderId, last, async (signal) => {
      const list = await lookup({
        context,
        sentAfter: attempt.createdAt,
        sentBefore,
        known,
        signal,
      });
      // Not read to the end is not read.
      if (list.status === 'UNAVAILABLE') throw new Error('the order list could not be read');
      return list;
    });
    if (found === null) return this.waitOrGiveUp(run, ageMs, { lookup: 'UNAVAILABLE' });
    this.reads.answered(adapter.code, context.orderId);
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
      const status = await this.reads.read(adapter, context.orderId, last, async (signal) =>
        checkedConfirm(
          await adapter.confirm(context, run.externalRef, { supplierOrderId: id, signal }),
          id,
        ),
      );
      // An answer nobody understands is no proof that the supplier is back.
      if (status !== null && status.status !== 'UNKNOWN')
        this.reads.answered(adapter.code, context.orderId);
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
      await sleep(adapter.supplierOrders.pollMs ?? this.timing.pollMs);
    }
  }

  private async waitOrGiveUp(run: Run, ageMs: number, facts: Facts): Promise<DriveStep> {
    const leftMs = this.timing.supplierConfirmTimeoutMs - ageMs;
    if (leftMs > 0) {
      const waitMs = Math.max(
        supplierWaitMs(ageMs, leftMs),
        this.reads.backoffMs(run.context.orderId),
      );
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
    this.reads.forget(orderId);
    await this.reviewer.review(orderId, attempt.id, reason, { supplier: facts });
    return 'DONE';
  }
}
