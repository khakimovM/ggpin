import { randomBytes } from 'node:crypto';
import { transitionOrder } from '@repo/db';
import { tiyinToSom } from '@repo/shared';
import {
  buildOrdersCatalog,
  insertPaidOrder,
  insertQuote,
  type OrdersCatalog,
} from '../../modules/orders/__tests__/orders-e2e.fixtures';
import { OrderQuarantineRepository } from '../../modules/orders/admin/order-quarantine.repository';
import { OrderQuarantineService } from '../../modules/orders/admin/order-quarantine.service';
import { WorkerLiveness } from '../../modules/orders/admin/worker-liveness';
import { sentCodeFor } from '../../common/admin/owner-otp/__tests__/owner-otp.testing';
import { OwnerOtpVerifier } from '../../common/admin/owner-otp/owner-otp.verifier';
import type { OperatorChannel } from '../../modules/orders/admin/operator-channel';
import { MANUAL_PROOF, heldOrder, moneyOf, processingOrder } from './order-cli.fixtures';
import { ACTOR, useOpsE2e } from './ops-e2e.harness';

// order:quarantine-after-restore on the real database (owner decision 2026-12-04): every PAID /
// QUEUED / HELD / PROCESSING order goes to NEEDS_REVIEW (RESTORE_QUARANTINE) in ONE transaction,
// with an OrderEvent and an AuditLog each; the owner's code is always asked, bound to the sum and
// the count; a re-run writes nothing; then order:resolve decides each one.
// The command takes the WHOLE database (that is its job): this file counts the scope itself
// instead of assuming only its own orders are open.

const t = useOpsE2e();
const REASON = 'restored from the 03:00 dump';
const WHO = ['--reason', REASON, '--operator', ACTOR.operator];
const TARGET_ALL = 'restore-quarantine before=-';
let catalog: OrdersCatalog;

beforeAll(async () => {
  catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
});

function fields(out: readonly string[]): Record<string, string> {
  const all: Record<string, string> = {};
  for (const line of out) {
    const at = line.indexOf('=');
    if (at > 0 && !line.includes(' ')) all[line.slice(0, at)] = line.slice(at + 1);
  }
  return all;
}

async function paidOrder(userId: string): Promise<string> {
  const { orderId } = await insertPaidOrder(t.db(), await insertQuote(t.db(), catalog, userId));
  return orderId;
}

async function queuedOrder(userId: string): Promise<string> {
  const orderId = await paidOrder(userId);
  await t
    .db()
    .$transaction((tx) =>
      transitionOrder(tx, { orderId, from: 'PAID', to: 'QUEUED', actor: 'system' }),
    );
  return orderId;
}

/** One order in each quarantinable status, of one fresh user. */
async function openOrders(): Promise<string[]> {
  const userId = await t.user();
  return [
    await paidOrder(userId),
    await queuedOrder(userId),
    await heldOrder(t.db(), catalog, userId, 'hot wallet low'),
    await processingOrder(t.db(), catalog, userId),
  ];
}

/** What the command will take: every open order of the database and the sum of their totals. */
async function scopeNow(): Promise<{ count: number; total: bigint }> {
  const rows = await t.db().order.findMany({
    where: { status: { in: ['PAID', 'QUEUED', 'HELD', 'PROCESSING'] } },
    select: { priceTiyin: true, discountTiyin: true },
  });
  return {
    count: rows.length,
    total: rows.reduce((sum, r) => sum + r.priceTiyin - r.discountTiyin, 0n),
  };
}

const quarantineAudits = (orderIds: readonly string[]) =>
  t.db().auditLog.findMany({
    where: { action: 'ORDER_RESTORE_QUARANTINE', targetId: { in: [...orderIds] } },
  });

describe('order:quarantine-after-restore (real Postgres)', () => {
  it('without the owner code (none, a wrong amount, a wrong code) nothing is written', async () => {
    const mine = await openOrders();
    const { total } = await scopeNow();
    const argv = ['order:quarantine-after-restore', ...WHO];
    for (const answers of [[tiyinToSom(total), ''], ['1'], [tiyinToSom(total), '000000']]) {
      const refused = await t.run(argv, answers);
      expect(refused.code).toBe(1);
    }
    // The service itself refuses without a code, whatever its caller asked.
    const direct = t.app().get(OrderQuarantineService);
    await expect(
      direct.quarantine({ reason: REASON, operator: ACTOR.operator, confirmAmountTiyin: total }),
    ).rejects.toMatchObject({ details: { field: 'otp', reason: 'OTP_REQUIRED' } });
    for (const id of mine) expect((await moneyOf(t.db(), id)).status).not.toBe('NEEDS_REVIEW');
    expect(await quarantineAudits(mine)).toEqual([]);
  });

  it('not the owner: outside the CLI channel the service refuses before reading a row', async () => {
    const app = t.app();
    const lookAlike = Object.freeze({ kind: 'CLI' }) as unknown as OperatorChannel;
    const service = new OrderQuarantineService(
      app.get(OrderQuarantineRepository),
      app.get(OwnerOtpVerifier),
      lookAlike,
      app.get(WorkerLiveness),
    );
    await expect(service.preview({})).rejects.toMatchObject({
      details: { field: 'actor', reason: 'OWNER_REQUIRED' },
    });
    await expect(
      service.quarantine({ reason: REASON, operator: ACTOR.operator }),
    ).rejects.toMatchObject({ details: { field: 'actor', reason: 'OWNER_REQUIRED' } });
  });

  it('with the code: all open orders in ONE run, an event and an audit row each; a re-run writes nothing; then order:resolve', async () => {
    const mine = await openOrders();
    const before = await scopeNow();
    const argv = ['order:quarantine-after-restore', ...WHO];
    let code = '';
    const readCode = async (): Promise<string> => {
      code = await sentCodeFor(t.app(), TARGET_ALL);
      return code;
    };

    const first = await t.run(argv, [tiyinToSom(before.total), readCode]);
    expect(first.code).toBe(0);
    expect(first.asked).toHaveLength(2);
    expect(fields(first.out)).toMatchObject({
      inScope: String(before.count),
      applied: 'true',
      quarantined: String(before.count),
    });
    expect(code).toMatch(/^\d{6}$/);
    expect([...first.out, ...first.err].join('\n')).not.toContain(code);
    expect((await scopeNow()).count).toBe(0);
    const statuses = ['PAID', 'QUEUED', 'HELD', 'PROCESSING'];
    for (const [i, id] of mine.entries()) {
      const row = await t.db().order.findUniqueOrThrow({ where: { id } });
      expect([row.status, row.statusReason]).toEqual(['NEEDS_REVIEW', 'RESTORE_QUARANTINE']);
      const event = await t.db().orderEvent.findFirstOrThrow({
        where: { orderId: id, to: 'NEEDS_REVIEW' },
      });
      expect(event).toMatchObject({ from: statuses[i], actor: `ADMIN:${ACTOR.operator}` });
    }
    const audits = await quarantineAudits(mine);
    expect(audits).toHaveLength(4);
    for (const audit of audits) {
      expect(audit).toMatchObject({ actorType: 'CLI', actorId: null, reason: REASON });
      expect(audit.after).toMatchObject({ otpVerified: true, operator: { role: 'OWNER' } });
    }

    // Idempotent: nothing in scope, no code asked, nothing written.
    const again = await t.run(argv);
    expect(again.code).toBe(0);
    expect(again.asked).toEqual([]);
    expect(fields(again.out)).toMatchObject({ inScope: '0', applied: 'false', quarantined: '0' });
    expect(await quarantineAudits(mine)).toHaveLength(4);

    // The way out is order:resolve with the owner's MANUAL evidence and, for a refund, the
    // RESTORE_CHECKED statement (security audit M-1): without it nothing is asked or written.
    const paid = mine[0] ?? '';
    const resolveArgv = [
      'order:resolve',
      paid,
      '--failed',
      '--proof',
      JSON.stringify(MANUAL_PROOF),
      ...WHO,
    ];
    const unchecked = await t.run(resolveArgv);
    expect(unchecked.code).toBe(1);
    expect(unchecked.asked).toEqual([]);
    expect(unchecked.err.join(' ')).toContain('RESTORE_CHECK_REQUIRED');
    const resolved = await t.run(
      [...resolveArgv, '--restore-checked'],
      [tiyinToSom(550_000n), t.codeFor(`order ${paid} FAILED MANUAL`)],
    );
    expect(resolved.err).toEqual([expect.stringContaining('you state: ')]);
    expect(resolved.code).toBe(0);
    const after = await moneyOf(t.db(), paid);
    expect(after.status).toBe('REFUNDED');
    expect(after.refunds).toHaveLength(1);
    // SA I-2: out of review the statement is not judged again; the re-run is a replay.
    const replay = await t.run([...resolveArgv, '--restore-checked']);
    expect(replay.code).toBe(0);
    expect(replay.asked).toEqual([]);
    expect(replay.out).toContain('applied=false');
    expect((await moneyOf(t.db(), paid)).refunds).toHaveLength(1);
  });

  it('--before limits the scope to older orders; a set that changed after the code is refused', async () => {
    const older = await openOrders();
    const newer = await openOrders();
    // The cut is the DATABASE's clock (createdAt is stamped by the order guard), not this process's.
    const first = await t.db().order.findUniqueOrThrow({ where: { id: newer[0] ?? '' } });
    const cut = first.createdAt.toISOString();
    const argv = ['order:quarantine-after-restore', '--before', cut, ...WHO];
    const service = t.app().get(OrderQuarantineService);
    const preview = await service.preview({ before: cut });
    const ids = preview.orders.map((o) => o.id);
    for (const id of older) expect(ids).toContain(id);
    for (const id of newer) expect(ids).not.toContain(id);

    // The code is bound to the set (sum and count): the worker parks one of them after the code
    // was sent -> the set the owner confirmed is gone, nothing is written.
    const target = `restore-quarantine before=${cut}`;
    const processing = older[3] ?? '';
    const sneaky = async (): Promise<string> => {
      const codeNow = await sentCodeFor(t.app(), target);
      await t.db().$transaction((tx) =>
        transitionOrder(tx, {
          orderId: processing,
          from: 'PROCESSING',
          to: 'NEEDS_REVIEW',
          actor: 'system',
          reason: 'CONFIRM_TIMEOUT',
        }),
      );
      return codeNow;
    };
    expect(preview.outsideCount).toBeGreaterThanOrEqual(newer.length);
    // m2: the open orders newer than the cut are confirmed first (a wrong count stops the run).
    const unconfirmed = await t.run(argv, ['0']);
    expect(unconfirmed.code).toBe(1);
    expect(unconfirmed.asked).toHaveLength(1);
    const outside = String(preview.outsideCount);
    const changed = await t.run(argv, [outside, tiyinToSom(preview.totalTiyin), sneaky]);
    expect(changed.code).toBe(1);
    expect(await quarantineAudits(older)).toEqual([]);

    const now = await service.preview({ before: cut });
    const ok = await t.run(argv, [
      String(now.outsideCount),
      tiyinToSom(now.totalTiyin),
      t.codeFor(target),
    ]);
    expect(ok.err.filter((l) => !l.startsWith('next:'))).toEqual([]);
    expect(ok.code).toBe(0);
    expect(await quarantineAudits(older)).toHaveLength(3);
    for (const id of older) expect((await moneyOf(t.db(), id)).status).toBe('NEEDS_REVIEW');
    expect(await quarantineAudits(newer)).toEqual([]);
    for (const id of newer) expect((await moneyOf(t.db(), id)).status).not.toBe('NEEDS_REVIEW');
  });

  it('a --before without an offset is refused before anything is read', async () => {
    const result = await t.run([
      'order:quarantine-after-restore',
      '--before',
      '2026-12-04T03:00:00',
      ...WHO,
    ]);
    expect(result.code).not.toBe(0);
    expect(result.asked).toEqual([]);
  });
});
