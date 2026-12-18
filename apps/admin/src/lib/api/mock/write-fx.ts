// `POST /admin/fx` of the dev mock (docs/04 «Sozlamalar va kurs»): the owner's rate. Like the
// contract: bounds first, then the jump rule asks for the re-typed rate (RATE_MISMATCH) and the
// code; TON_UZS is derived in the same write from the other pair's newest rate. And
// `POST /admin/fx/jump-limit`: raising the live TON limit asks for the code.
import {
  AdminFxJumpLimitBodySchema,
  AdminFxJumpLimitResponseSchema,
  AdminFxSetBodySchema,
  AdminFxSetResponseSchema,
  MANUAL_FX_RATE_BOUNDS,
  MANUAL_FX_SOURCE,
  derivedFxSource,
  fxRateWithin,
  multiplyRates,
  type AdminFxRate,
} from '@repo/shared';
import { mid } from './data-common';
import { fxCodeNeeded, fxJumpLimitBps, latestRate } from './fx-view';
import { ok, type MockRoute } from './router';
import { checkCode, fieldError, writeRoute } from './write-kit';

export const fxWriteRoutes: readonly MockRoute[] = [
  writeRoute({
    pattern: '/admin/fx',
    permission: 'fx.set',
    body: AdminFxSetBodySchema,
    response: AdminFxSetResponseSchema,
    run: (context) => {
      const { pair, rate, confirmRate, reason } = context.body;
      const { journal } = context;
      if (!fxRateWithin(pair, rate, MANUAL_FX_RATE_BOUNDS[pair])) {
        return fieldError('rate', 'OUT_OF_BOUNDS');
      }
      const required = fxCodeNeeded(pair, rate, journal);
      if (required && confirmRate !== rate) return fieldError('confirmRate', 'RATE_MISMATCH');
      const refused = checkCode(context, {
        required,
        confirmation: { action: 'fx.set', pair, rate },
      });
      if (refused !== null) return refused;
      const createdAt = context.now.toISOString();
      const id = (n: number) => mid('fxm', journal.fxRates.length + n);
      const fxRate: AdminFxRate = { id: id(1), pair, rate, source: MANUAL_FX_SOURCE, createdAt };
      const other = latestRate(pair === 'TON_USDT' ? 'USDT_UZS' : 'TON_USDT', journal);
      const [ton, usdt] = pair === 'TON_USDT' ? [fxRate, other] : [other, fxRate];
      const derived: AdminFxRate | null =
        ton === undefined || usdt === undefined
          ? null
          : {
              id: id(2),
              pair: 'TON_UZS',
              rate: multiplyRates(ton.rate, usdt.rate, 'up'),
              source: derivedFxSource(ton.id, usdt.id),
              createdAt,
            };
      journal.fxRates.unshift(...(derived === null ? [fxRate] : [derived, fxRate]));
      context.audit({ action: 'FX_SET', targetType: 'FxRate', targetId: fxRate.id, reason });
      return ok({ fxRate, derived, auditId: context.auditId, applied: true });
    },
  }),
  writeRoute({
    pattern: '/admin/fx/jump-limit',
    permission: 'fx.jumpLimit',
    body: AdminFxJumpLimitBodySchema,
    response: AdminFxJumpLimitResponseSchema,
    run: (context) => {
      const { maxJumpBps, reason } = context.body;
      const { journal, auditId } = context;
      const previousBps = fxJumpLimitBps(journal);
      const refused = checkCode(context, {
        required: maxJumpBps > previousBps,
        confirmation: { action: 'fx.jumpLimit', maxJumpBps },
      });
      if (refused !== null) return refused;
      if (maxJumpBps === previousBps) {
        return ok({ maxJumpBps, previousBps, auditId: null, applied: false });
      }
      journal.fxJumpLimit = { maxJumpBps, setAt: context.now.toISOString() };
      context.audit({
        action: 'FX_JUMP_LIMIT',
        targetType: 'FxJumpLimit',
        targetId: auditId,
        reason,
      });
      return ok({ maxJumpBps, previousBps, auditId, applied: true });
    },
  }),
];
