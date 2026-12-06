import { IllegalOrderTransitionError, type OrderStatus } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import {
  RestrictedTransitionError,
  quarantineOrderAfterRestore,
  transitionOrder,
} from '../src/index';
import { expectGuard } from './check-helpers';
import { db } from './client';
import { captureError, events, paidOrder, statusOf } from './order-fixtures';
import {
  QUARANTINE_ONLY,
  QUARANTINE_OPERATOR,
  quarantineAudit,
  quarantineNow as quarantine,
  expectCommitRefused,
} from './quarantine-fixtures';

// The restore quarantine (owner decision 2026-12-04, migration restore_quarantine): PAID / QUEUED /
// HELD / PROCESSING -> NEEDS_REVIEW with reason RESTORE_QUARANTINE, only through the owner CLI's
// audit row; the processor and the admin paths cannot take the new edges, and a quarantined order
// leaves review only by an operator's decision, never the reconciler's.

/** A raw status write of the edge, with the reason and an audit row as given. */
const rawMove = (
  orderId: string,
  from: OrderStatus,
  statusReason: 'RESTORE_QUARANTINE' | 'ADAPTER_ERROR' | null,
  audit: Parameters<typeof quarantineAudit>[3] | null,
) =>
  db.$transaction(async (tx) => {
    await tx.order.update({
      where: { id: orderId },
      data: { status: 'NEEDS_REVIEW', statusReason },
    });
    if (audit !== null) await quarantineAudit(tx, orderId, from, audit);
  });

describe('the database: PAID / QUEUED / HELD -> NEEDS_REVIEW belongs to the quarantine alone', () => {
  it.each(QUARANTINE_ONLY)(
    '%s: refused without the reason, then without a valid audit row',
    async (from) => {
      const { order } = await paidOrder(from);
      await expectGuard(rawMove(order.id, from, null, null), "restore quarantine's alone");
      await expectGuard(rawMove(order.id, from, 'ADAPTER_ERROR', {}), "restore quarantine's alone");
      // The reason without the owner CLI's row is refused at COMMIT, and so is a row of another kind.
      await expectCommitRefused(
        rawMove(order.id, from, 'RESTORE_QUARANTINE', null),
        'without its ORDER_RESTORE_QUARANTINE',
      );
      for (const broken of [
        { actorType: 'ADMIN' },
        { after: { otpVerified: false } },
        { after: { operator: { type: 'CLI', id: 'x', role: 'OPERATOR' } } },
        { after: { from: 'PROCESSING' } },
      ]) {
        await expectCommitRefused(
          rawMove(order.id, from, 'RESTORE_QUARANTINE', broken),
          'without its ORDER_RESTORE_QUARANTINE',
        );
      }
      expect(await statusOf(order.id)).toBe(from);
      await rawMove(order.id, from, 'RESTORE_QUARANTINE', {});
      expect(await statusOf(order.id)).toBe('NEEDS_REVIEW');
    },
  );

  it('PROCESSING -> NEEDS_REVIEW stays the processor edge; with the quarantine reason it needs the row', async () => {
    const system = await paidOrder('PROCESSING');
    await rawMove(system.order.id, 'PROCESSING', 'ADAPTER_ERROR', null);
    const quarantined = await paidOrder('PROCESSING');
    await expectCommitRefused(
      rawMove(quarantined.order.id, 'PROCESSING', 'RESTORE_QUARANTINE', null),
      'without its ORDER_RESTORE_QUARANTINE',
    );
  });

  it('the reason is never set beside a status that stays, nor on any other move', async () => {
    const review = await paidOrder('NEEDS_REVIEW');
    await expectGuard(
      db.order.update({
        where: { id: review.order.id },
        data: { statusReason: 'RESTORE_QUARANTINE' },
      }),
      'set only by the restore quarantine',
    );
    const processing = await paidOrder('PROCESSING');
    await expectGuard(
      db.order.update({
        where: { id: processing.order.id },
        data: { status: 'HELD', statusReason: 'RESTORE_QUARANTINE' },
      }),
      'set only by the restore quarantine',
    );
  });
});

describe('the application: only quarantineOrderAfterRestore takes the edges', () => {
  it.each(QUARANTINE_ONLY)(
    '%s: system and admin are refused by the state machine',
    async (from) => {
      const { order } = await paidOrder(from);
      for (const actor of ['system', 'admin'] as const) {
        const error = await captureError(
          db.$transaction((tx) =>
            transitionOrder(tx, {
              orderId: order.id,
              from,
              to: 'NEEDS_REVIEW',
              reason: 'RESTORE_QUARANTINE',
              ...(actor === 'admin' ? { actor, actorRef: 'op-1' } : { actor }),
            }),
          ),
        );
        expect(error, actor).toBeInstanceOf(IllegalOrderTransitionError);
      }
      // Its own actor is not available through the public writer either.
      const error = await captureError(
        db.$transaction((tx) =>
          transitionOrder(tx, {
            orderId: order.id,
            from,
            to: 'NEEDS_REVIEW',
            reason: 'RESTORE_QUARANTINE',
            actor: 'restore_quarantine',
            actorRef: 'e2e-owner',
          }),
        ),
      );
      expect(error).toBeInstanceOf(RestrictedTransitionError);
      expect(await statusOf(order.id)).toBe(from);
    },
  );

  it('the processor cannot park a PROCESSING order with the quarantine reason', async () => {
    const { order } = await paidOrder('PROCESSING');
    const error = await captureError(
      db.$transaction((tx) =>
        transitionOrder(tx, {
          orderId: order.id,
          from: 'PROCESSING',
          to: 'NEEDS_REVIEW',
          reason: 'RESTORE_QUARANTINE',
          actor: 'system',
        }),
      ),
    );
    expect(error).toBeInstanceOf(RestrictedTransitionError);
  });

  it.each(['PAID', 'QUEUED', 'HELD', 'PROCESSING'] as const)(
    '%s: the helper writes NEEDS_REVIEW, the event and the audit row; a second run writes nothing',
    async (from) => {
      const { order } = await paidOrder(from);
      const done = await quarantine(order.id);
      expect(done?.from).toBe(from);
      const row = await db.order.findUniqueOrThrow({ where: { id: order.id } });
      expect([row.status, row.statusReason]).toEqual(['NEEDS_REVIEW', 'RESTORE_QUARANTINE']);
      const last = (await events(order.id)).at(-1);
      expect(last).toMatchObject({ from, to: 'NEEDS_REVIEW', actor: 'ADMIN:e2e-owner' });
      expect(last?.note).toBe(`restore quarantine (audit ${String(done?.auditId)})`);
      const audit = await db.auditLog.findUniqueOrThrow({ where: { id: done?.auditId ?? '' } });
      expect(audit).toMatchObject({
        actorType: 'CLI',
        actorId: null,
        action: 'ORDER_RESTORE_QUARANTINE',
        targetId: order.id,
        reason: 'restored from the 03:00 backup',
        ip: '203.0.113.9',
      });
      expect(audit.after).toMatchObject({ from, otpVerified: true, operator: { role: 'OWNER' } });

      const eventCount = (await events(order.id)).length;
      expect(await quarantine(order.id)).toBeNull();
      expect(await db.auditLog.count({ where: { targetId: order.id } })).toBe(1);
      expect(await events(order.id)).toHaveLength(eventCount);
    },
  );

  it('the helper refuses an operator that is not the owner CLI with a verified code', async () => {
    const { order } = await paidOrder('QUEUED');
    for (const operator of [
      { ...QUARANTINE_OPERATOR, otpVerified: false },
      { ...QUARANTINE_OPERATOR, type: 'ADMIN' },
      { ...QUARANTINE_OPERATOR, id: ' ' },
    ]) {
      const error = await captureError(
        db.$transaction((tx) =>
          quarantineOrderAfterRestore(tx, {
            orderId: order.id,
            operator: operator as unknown as typeof QUARANTINE_OPERATOR,
            reason: 'restore',
            before: null,
          }),
        ),
      );
      expect(error).toBeInstanceOf(Error);
    }
    expect(await statusOf(order.id)).toBe('QUEUED');
  });
});
