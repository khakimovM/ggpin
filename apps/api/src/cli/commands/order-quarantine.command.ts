import { validationError } from '../../common/admin/admin-input';
import { AppError } from '../../common/exceptions/app-error';
import { OrderQuarantineService } from '../../modules/orders/admin/order-quarantine.service';
import {
  ACTOR_OPTIONS,
  ACTOR_USAGE,
  actorOf,
  confirmOwner,
  money,
  parse,
  report,
  text,
  type CliCommand,
} from './command';

const USAGE =
  `order:quarantine-after-restore [--before <ISO instant with offset>] ${ACTOR_USAGE}\n` +
  '   Run right after a database restore (PITR or dump) with the API AND the worker stopped (no\n' +
  '   new order, no payout). A running fulfillment worker (its Redis heartbeat), or a heartbeat\n' +
  '   that cannot be read, refuses the command (WORKER_RUNNING / WORKER_STATE_UNKNOWN; no\n' +
  '   override). The API is not checked: if it must stay up, give --before (the restore point)\n' +
  '   yourself; newer open orders are then counted and left alone, and you confirm that count\n' +
  '   first. Without --before every open order is taken. Every\n' +
  '   PAID, QUEUED, HELD and PROCESSING order (created before --before when given) may have been\n' +
  '   paid out after the restore point, so ONE transaction moves them all to NEEDS_REVIEW\n' +
  '   (reason RESTORE_QUARANTINE) with an order event and an audit row each. No money moves, no\n' +
  "   message. Always needs the owner's code (re-type the sum of the orders' totals). A re-run\n" +
  '   writes nothing. Then decide each order: order:show, then order:resolve (not delivered:\n' +
  '   --failed refunds it) or order:deliver-after-restore (delivered after the restore point).';

/**
 * order:quarantine-after-restore (owner decision 2026-12-04). Shows the orders first, asks the
 * owner's code for exactly that set, then one transaction quarantines them all; prints the count.
 */
export const ORDER_QUARANTINE_COMMAND: CliCommand = {
  name: 'order:quarantine-after-restore',
  summary: 'after a DB restore: park every PAID/QUEUED/HELD/PROCESSING order in NEEDS_REVIEW',
  usage: USAGE,
  async run(ctx, argv) {
    const p = parse(argv, { ...ACTOR_OPTIONS, before: { type: 'string' } }, 0);
    const { reason, actor } = actorOf(ctx, p);
    const before = text(p, 'before');
    const service = ctx.app.get(OrderQuarantineService);

    const preview = await service.preview({ before }).catch((error: unknown) => {
      // Security audit M-2: say what to do, then refuse as usual (the runner prints the code).
      if (error instanceof AppError && error.details?.['reason'] === 'WORKER_RUNNING') {
        ctx.io.err(
          'the fulfillment worker is running (worker:heartbeat): stop it first; after a crash ' +
            'its heartbeat expires within 30 s',
        );
      }
      throw error;
    });
    for (const order of preview.orders) {
      ctx.io.out(
        `in scope: ${order.id} #${String(order.number)} ${order.status} ${money(order.totalTiyin)}`,
      );
    }
    report(ctx, {
      before: preview.before === null ? null : preview.before.toISOString(),
      inScope: preview.count,
      total: money(preview.totalTiyin),
      outsideScope: preview.outsideCount,
    });
    // Review m2: open orders newer than --before stay with the worker; the owner says so first
    // (the count is in the code's binding too).
    if (preview.count > 0 && preview.outsideCount > 0) {
      const outside = String(preview.outsideCount);
      const typed = await ctx.io.prompt(
        `${outside} open order(s) were created at or after --before and stay as they are. ` +
          'Re-type that number to go on: ',
      );
      if (typed.trim() !== outside) throw validationError('outsideScope', 'NOT_CONFIRMED');
    }
    // Nothing in scope (a re-run): no code is asked and nothing is written.
    const confirmation =
      preview.count === 0
        ? { fields: {}, done: () => Promise.resolve() }
        : await confirmOwner(
            ctx,
            {
              action: 'order:quarantine',
              amountTiyin: preview.totalTiyin,
              target: preview.otpTarget,
              flags: preview.otpFlags,
            },
            { always: true },
          );
    try {
      const done = await service.quarantine({
        before,
        reason,
        operator: actor.operator,
        ip: actor.ip ?? null,
        osUser: actor.osUser ?? null,
        ...confirmation.fields,
      });
      for (const order of done.orders) {
        ctx.io.out(`quarantined: ${order.orderId} from ${order.from} audit ${order.auditId}`);
      }
      report(ctx, { applied: done.applied, quarantined: done.count });
      if (done.count > 0) {
        ctx.io.err('next: decide each order with order:show and order:resolve');
      }
    } finally {
      await confirmation.done();
    }
  },
};
