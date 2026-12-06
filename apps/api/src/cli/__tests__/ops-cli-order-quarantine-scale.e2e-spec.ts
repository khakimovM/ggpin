import { randomBytes } from 'node:crypto';
import { transitionOrder } from '@repo/db';
import { tiyinToSom } from '@repo/shared';
import { sentCodeFor } from '../../common/admin/owner-otp/__tests__/owner-otp.testing';
import { OwnerOtpIssuer } from '../../common/admin/owner-otp/owner-otp.issuer';
import { OwnerOtpVerifier } from '../../common/admin/owner-otp/owner-otp.verifier';
import { PrismaService } from '../../infra/prisma/prisma.service';
import type { Db } from '../../infra/prisma/db';
import {
  buildOrdersCatalog,
  insertPaidOrder,
  insertQuote,
  type OrdersCatalog,
} from '../../modules/orders/__tests__/orders-e2e.fixtures';
import { cliChannelForCliModule } from '../../modules/orders/admin/operator-channel';
import { OrderQuarantineRepository } from '../../modules/orders/admin/order-quarantine.repository';
import { OrderQuarantineService } from '../../modules/orders/admin/order-quarantine.service';
import { WorkerLiveness } from '../../modules/orders/admin/worker-liveness';
import { processingOrder } from './order-cli.fixtures';
import { ACTOR, useOpsE2e } from './ops-e2e.harness';

// order:quarantine-after-restore at scale and under a race (review M2, m5; owner 2026-12-04):
// 500 open orders go in ONE transaction within its limit (the time is printed for the report), and
// a set that changes between the owner's code and the locks is refused with SCOPE_CHANGED, nothing
// written. The command takes the whole database: this file counts the scope itself.

const t = useOpsE2e();
const REASON = 'restored from the 03:00 dump';
const WHO = ['--reason', REASON, '--operator', ACTOR.operator];
const TARGET_ALL = 'restore-quarantine before=-';
let catalog: OrdersCatalog;

beforeAll(async () => {
  catalog = await buildOrdersCatalog(t.db(), randomBytes(4).toString('hex'));
});

const openCount = () =>
  t.db().order.count({ where: { status: { in: ['PAID', 'QUEUED', 'HELD', 'PROCESSING'] } } });

/** The repository with a hook that runs (and commits elsewhere) right before the locks. */
class RacingRepository extends OrderQuarantineRepository {
  constructor(
    prisma: PrismaService,
    private readonly beforeLock: () => Promise<void>,
  ) {
    super(prisma);
  }

  override async lockOrders(tx: Db, orderIds: readonly string[]): Promise<void> {
    await this.beforeLock();
    return super.lockOrders(tx, orderIds);
  }
}

describe('order:quarantine-after-restore: scale and race', () => {
  it('m5: the set changes after the code, before the locks: SCOPE_CHANGED, nothing written', async () => {
    const userId = await t.user();
    const racing = await processingOrder(t.db(), catalog, userId);
    const repo = new RacingRepository(t.app().get(PrismaService), async () => {
      // The worker parks one of the confirmed orders on its own connection meanwhile.
      await t.db().$transaction((tx) =>
        transitionOrder(tx, {
          orderId: racing,
          from: 'PROCESSING',
          to: 'NEEDS_REVIEW',
          actor: 'system',
          reason: 'CONFIRM_TIMEOUT',
        }),
      );
    });
    const service = new OrderQuarantineService(
      repo,
      t.app().get(OwnerOtpVerifier),
      cliChannelForCliModule(),
      t.app().get(WorkerLiveness),
    );
    const preview = await service.preview({});
    expect(preview.orders.map((o) => o.id)).toContain(racing);
    const challenge = await t.app().get(OwnerOtpIssuer).issue({
      action: 'order:quarantine',
      amountTiyin: preview.totalTiyin,
      target: preview.otpTarget,
      flags: preview.otpFlags,
    });
    const code = await sentCodeFor(t.app(), TARGET_ALL);
    await expect(
      service.quarantine({
        reason: REASON,
        operator: ACTOR.operator,
        confirmAmountTiyin: preview.totalTiyin,
        otp: { challengeId: challenge.challengeId, code },
      }),
    ).rejects.toMatchObject({ details: { field: 'orders', reason: 'SCOPE_CHANGED' } });
    const audits = await t.db().auditLog.count({
      where: {
        action: 'ORDER_RESTORE_QUARANTINE',
        targetId: { in: preview.orders.map((o) => o.id) },
      },
    });
    expect(audits).toBe(0);
    expect(await openCount()).toBe(preview.count - 1);
  });

  it('M2: 500 open orders in one transaction, within its limit', async () => {
    const userId = await t.user();
    for (let batch = 0; batch < 25; batch += 1) {
      await Promise.all(
        Array.from({ length: 20 }, async () => {
          await insertPaidOrder(t.db(), await insertQuote(t.db(), catalog, userId));
        }),
      );
    }
    const before = await openCount();
    expect(before).toBeGreaterThanOrEqual(500);
    const total = (await t.app().get(OrderQuarantineService).preview({})).totalTiyin;
    const started = Date.now();
    const run = await t.run(
      ['order:quarantine-after-restore', ...WHO],
      [tiyinToSom(total), () => sentCodeFor(t.app(), TARGET_ALL)],
    );
    const elapsedMs = Date.now() - started;
    // The number the review asked for (M2): printed, not asserted beyond the transaction's limit.
    console.log(`restore quarantine of ${String(before)} orders took ${String(elapsedMs)} ms`);
    expect(run.err.filter((l) => !l.startsWith('next:'))).toEqual([]);
    expect(run.code).toBe(0);
    expect(run.out).toContain(`quarantined=${String(before)}`);
    expect(await openCount()).toBe(0);
    expect(
      await t.db().order.count({ where: { userId, statusReason: 'RESTORE_QUARANTINE' } }),
    ).toBe(500);
  }, 300_000);
});
