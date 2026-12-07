import { Injectable, Inject } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { QuarantinableStatus } from '@repo/db';
import { totalAfterDiscount } from '@repo/shared';
import { checkedReason, validationError } from '../../../common/admin/admin-input';
import type { OtpAnswer } from '../../../common/admin/owner-otp/owner-otp';
import { OwnerOtpVerifier } from '../../../common/admin/owner-otp/owner-otp.verifier';
import { asRefusal, retryOnDeadlock } from './order-admin-errors';
import { WorkerLiveness } from './worker-liveness';
import { OrderQuarantineRepository, type QuarantineScopeRow } from './order-quarantine.repository';
import {
  OPERATOR_CHANNEL,
  assertOwnerChannel,
  checkedActor,
  cliQuarantineOperator,
  type OperatorChannel,
} from './operator-channel';

export interface QuarantineRequest {
  /** `--before <ISO>`: only orders created before it (an offset is required). */
  readonly before?: string | undefined;
}

export interface QuarantineInput extends QuarantineRequest {
  readonly reason: string;
  readonly operator: string;
  readonly ip?: string | null;
  readonly osUser?: string | null;
  readonly confirmAmountTiyin?: bigint;
  readonly otp?: OtpAnswer;
}

export interface QuarantinePreviewOrder {
  readonly id: string;
  readonly number: number;
  readonly status: QuarantinableStatus;
  readonly totalTiyin: bigint;
}

/** What the CLI shows before the owner's code is asked (read without locks, checked again). */
export interface QuarantinePreview {
  readonly before: Date | null;
  readonly orders: readonly QuarantinePreviewOrder[];
  readonly count: number;
  /** The sum of the orders' totals: the amount the owner re-types and the code is bound to. */
  readonly totalTiyin: bigint;
  readonly otpTarget: string;
  readonly otpFlags: string;
  /** Open orders at or after `--before` that stay as they are (0 without a bound; review m2). */
  readonly outsideCount: number;
}

export interface QuarantineOutcome {
  /** False: nothing was in scope (a re-run after the quarantine); nothing was written. */
  readonly applied: boolean;
  readonly count: number;
  readonly orders: readonly {
    readonly orderId: string;
    readonly from: QuarantinableStatus;
    readonly auditId: string;
  }[];
}

// An ISO 8601 instant WITH its offset: a bare local time would mean another moment on the server.
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

function parseBefore(raw: string | undefined): Date | null {
  if (raw === undefined) return null;
  const ms = Date.parse(raw);
  if (!ISO_INSTANT.test(raw) || Number.isNaN(ms)) throw validationError('before');
  return new Date(ms);
}

/**
 * Prisma's interactive transaction limits for `count` orders (review M2): the default 5 s does not
 * cover a few hundred orders (5 short statements each). Every statement stays far below the api's
 * statement_timeout (20 s) and the gaps below its idle_in_transaction_session_timeout (30 s).
 */
export function quarantineTxOptions(count: number): { timeout: number; maxWait: number } {
  return { maxWait: 10_000, timeout: 15_000 + count * 60 };
}

/** The confirmed set in the code (review m1): a short hash of the sorted order ids. */
export function scopeIdsHash(ids: readonly string[]): string {
  return createHash('sha256')
    .update([...ids].sort().join(','))
    .digest('hex')
    .slice(0, 16);
}

const totalOf = (row: QuarantineScopeRow): bigint =>
  totalAfterDiscount(row.priceTiyin, row.discountTiyin);

/**
 * The rows read under the locks are exactly the confirmed ones: same ids, same totals and the same
 * statuses (SA L-2: an order that moved PAID -> QUEUED meanwhile is a new set; the owner confirms again).
 */
const sameScope = (
  locked: readonly QuarantineScopeRow[],
  confirmed: readonly QuarantinePreviewOrder[],
): boolean =>
  locked.length === confirmed.length &&
  locked.every((row, i) => {
    const seen = confirmed[i];
    return (
      seen !== undefined &&
      row.id === seen.id &&
      row.status === seen.status &&
      totalOf(row) === seen.totalTiyin
    );
  });

/**
 * `order:quarantine-after-restore` (owner decision 2026-12-04, before launch). After a PITR or dump
 * restore every order that is PAID / QUEUED / HELD / PROCESSING may have been paid out after the
 * restore point (its attempts and transfers lost with the rest), so the worker must not touch it:
 * ONE transaction moves them all to NEEDS_REVIEW (reason RESTORE_QUARANTINE) with an OrderEvent and
 * an AuditLog each (`quarantineOrderAfterRestore`, @repo/db); `order:resolve` then decides each one
 * with evidence. No money moves, no customer is notified.
 *
 * The owner only (I-4: the CLI channel; not reachable over HTTP), and always with the owner's bot
 * code, bound to the sum of the totals, the `--before` bound and the count. The code is checked
 * before the transaction; under the locks the set is read again and must be exactly the confirmed
 * one (SCOPE_CHANGED otherwise: nothing written, run again). Idempotent: a re-run finds nothing in
 * scope, asks no code and writes nothing (`applied: false`).
 */
@Injectable()
export class OrderQuarantineService {
  constructor(
    private readonly repo: OrderQuarantineRepository,
    private readonly otp: OwnerOtpVerifier,
    @Inject(OPERATOR_CHANNEL) private readonly channel: OperatorChannel,
    private readonly worker: WorkerLiveness,
  ) {}

  async preview(request: QuarantineRequest): Promise<QuarantinePreview> {
    assertOwnerChannel(this.channel);
    const before = parseBefore(request.before);
    // Security audit M-2: never beside a running worker (checked again before the transaction).
    await this.worker.assertStopped();
    const rows = await this.repo.scope(before);
    const outsideCount = before === null ? 0 : await this.repo.outsideScope(before);
    const orders = rows.map((row) => ({
      id: row.id,
      number: row.number,
      status: row.status,
      totalTiyin: totalOf(row),
    }));
    return {
      before,
      orders,
      count: orders.length,
      totalTiyin: orders.reduce((sum, o) => sum + o.totalTiyin, 0n),
      otpTarget: `restore-quarantine before=${before === null ? '-' : before.toISOString()}`,
      otpFlags: `count=${String(orders.length)} ids=${scopeIdsHash(orders.map((o) => o.id))} outside=${String(outsideCount)}`,
      outsideCount,
    };
  }

  async quarantine(input: QuarantineInput): Promise<QuarantineOutcome> {
    const actor = checkedActor(input);
    const reason = checkedReason(input.reason);
    const p = await this.preview(input);
    if (p.count === 0) return { applied: false, count: 0, orders: [] };
    if (input.otp === undefined) throw validationError('otp', 'OTP_REQUIRED');
    if (input.confirmAmountTiyin !== p.totalTiyin) throw validationError('confirmAmountTiyin');
    await this.otp.verify(input.otp, {
      action: 'order:quarantine',
      amountTiyin: input.confirmAmountTiyin,
      target: p.otpTarget,
      flags: p.otpFlags,
    });
    const operator = cliQuarantineOperator(this.channel, actor);
    await this.worker.assertStopped();
    try {
      return await retryOnDeadlock(() =>
        this.repo.transaction(async (tx) => {
          await this.repo.lockOrders(
            tx,
            p.orders.map((o) => o.id),
          );
          const locked = await this.repo.scope(p.before, tx);
          // The owner confirmed exactly these orders and this sum: anything else is a new decision.
          if (!sameScope(locked, p.orders)) {
            throw validationError('orders', 'SCOPE_CHANGED');
          }
          const done: QuarantineOutcome['orders'][number][] = [];
          for (const row of locked) {
            const moved = await this.repo.quarantine(tx, {
              orderId: row.id,
              operator,
              reason,
              before: p.before,
            });
            if (moved === null) throw validationError('orders', 'SCOPE_CHANGED');
            done.push({ orderId: moved.orderId, from: moved.from, auditId: moved.auditId });
          }
          return { applied: true, count: done.length, orders: done };
        }, quarantineTxOptions(p.count)),
      );
    } catch (error) {
      throw asRefusal(error);
    }
  }
}
