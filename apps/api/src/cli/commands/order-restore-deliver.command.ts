import { OrderRestoreDeliverService } from '../../modules/orders/admin/order-restore-deliver.service';
import {
  ACTOR_OPTIONS,
  ACTOR_USAGE,
  actorOf,
  confirmOwner,
  money,
  parse,
  positional,
  report,
  text,
  type CliCommand,
} from './command';

const USAGE =
  `order:deliver-after-restore <orderId> (--ton-tx <hash> | --fragment-ref <ref>) ${ACTOR_USAGE}\n` +
  '   Only an order that order:quarantine-after-restore parked (NEEDS_REVIEW, RESTORE_QUARANTINE)\n' +
  '   and that WAS delivered after the restore point. The evidence: the TON transaction that paid\n' +
  "   Fragment (64 hex, or base64 / base64url as explorers show it) or Fragment's reference of the\n" +
  '   request. ONE transaction re-creates the confirmed payout record, writes the audit row and\n' +
  '   moves the order to DELIVERED. No money moves, no message to the customer. One piece of\n' +
  "   evidence delivers one order. Always needs the owner's code (re-type the order total).\n" +
  '   A re-run with the same evidence writes nothing. Not delivered: order:resolve --failed.';

/** order:deliver-after-restore (owner decision 2026-12-04). */
export const ORDER_RESTORE_DELIVER_COMMAND: CliCommand = {
  name: 'order:deliver-after-restore',
  summary:
    'after a DB restore: close a quarantined order as DELIVERED with TON / Fragment evidence',
  usage: USAGE,
  async run(ctx, argv) {
    const p = parse(
      argv,
      { ...ACTOR_OPTIONS, 'ton-tx': { type: 'string' }, 'fragment-ref': { type: 'string' } },
      1,
    );
    const { reason, actor } = actorOf(ctx, p);
    const request = {
      orderId: positional(p, 0),
      tonTx: text(p, 'ton-tx'),
      fragmentRef: text(p, 'fragment-ref'),
    };
    const service = ctx.app.get(OrderRestoreDeliverService);
    const preview = await service.preview(request);
    report(ctx, {
      order: preview.orderId,
      number: preview.number,
      status: preview.status,
      statusReason: preview.statusReason,
      total: money(preview.totalTiyin),
      evidence: preview.evidenceKey,
    });
    const confirmation = preview.replay
      ? { fields: {}, done: () => Promise.resolve() }
      : await confirmOwner(
          ctx,
          {
            action: 'order:deliver-restored',
            amountTiyin: preview.totalTiyin,
            target: preview.otpTarget,
            flags: preview.evidenceKey,
          },
          { always: true },
        );
    try {
      const done = await service.deliver({
        ...request,
        reason,
        operator: actor.operator,
        ip: actor.ip ?? null,
        osUser: actor.osUser ?? null,
        ...confirmation.fields,
      });
      report(ctx, {
        applied: done.applied,
        delivered: done.orderId,
        attempt: done.attemptId,
        audit: done.auditId,
      });
    } finally {
      await confirmation.done();
    }
  },
};
