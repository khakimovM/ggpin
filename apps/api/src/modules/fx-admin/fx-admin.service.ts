import { Inject, Injectable } from '@nestjs/common';
import type { ManualFxPair } from '@repo/shared';
import { checkedReason, validationError } from '../../common/admin/admin-input';
import type { OtpAnswer } from '../../common/admin/owner-otp/owner-otp';
import { OwnerOtpVerifier } from '../../common/admin/owner-otp/owner-otp.verifier';
import { CLOCK, type Clock } from '../../common/clock/clock';
import { OrderAdminEffects } from '../orders/admin/order-admin-effects';
import {
  OPERATOR_CHANNEL,
  assertOwnerChannel,
  checkedActor,
  type OperatorChannel,
} from '../orders/admin/operator-channel';
import type { FxPlan } from './fx-admin.plan';
import { FxAdminRepository, type FxRow } from './fx-admin.repository';
import { checkedFx, previewFx, writeFx, type FxWriteDeps } from './fx-set.write';

export interface FxSetRequest {
  readonly pair: string;
  readonly rate: string;
}

export interface FxSetInput extends FxSetRequest {
  readonly reason: string;
  readonly operator: string;
  readonly ip?: string | null;
  readonly osUser?: string | null;
  /** The rate typed a second time; with the owner's code when the plan has flags. */
  readonly confirmRate?: string;
  readonly otp?: OtpAnswer;
}

export interface FxSetOutcome {
  readonly auditId: string;
  readonly row: FxRow;
  readonly derived: FxRow | null;
  readonly derivedSkip: string | null;
  readonly otpVerified: boolean;
  readonly adminAction: boolean;
}

/** What the owner's code for `fx:set` names: the pair and the exact rate. */
export function fxOtpTarget(pair: ManualFxPair, rate: string): string {
  return `fx ${pair} ${rate}`;
}

/**
 * `fx:set` (plan Q4 = (a), D-56 (3), D-35 (a), (b), (e)): the owner's manual rate, source
 * `manual`, until a real exchange source exists. Bounds refuse a typo outright; a move of more
 * than 10% from any manual row of the last 24 h (or no such row), or from the newest live row
 * (the owner's rows never stand in for it), needs the re-typed rate and the owner's code, bound
 * to the pair, the rate and the flags. In ONE transaction, serialised by an advisory lock and
 * re-planned under it: the row, the derived TON_UZS (when the other pair's manual rate is fresh)
 * and the AuditLog (FX_SET). The adminAction alert follows the commit.
 * Not reachable over HTTP (CLI channel only): the panel's `POST /admin/fx` has its own service
 * on the same write (fx-set.write.ts).
 */
@Injectable()
export class FxAdminService {
  private readonly deps: FxWriteDeps;

  constructor(
    private readonly repo: FxAdminRepository,
    private readonly otp: OwnerOtpVerifier,
    private readonly effects: OrderAdminEffects,
    @Inject(CLOCK) clock: Clock,
    @Inject(OPERATOR_CHANNEL) private readonly channel: OperatorChannel,
  ) {
    this.deps = { repo, clock };
  }

  async preview(request: FxSetRequest): Promise<FxPlan> {
    assertOwnerChannel(this.channel);
    return previewFx(this.deps, checkedFx(request));
  }

  async set(input: FxSetInput): Promise<FxSetOutcome> {
    assertOwnerChannel(this.channel);
    const reason = checkedReason(input.reason);
    const actor = checkedActor(input);
    const { pair, rate } = checkedFx(input);
    const plan = await this.preview({ pair, rate });
    const target = fxOtpTarget(pair, rate);
    const confirmed = input.confirmRate === rate ? 0n : undefined;
    if (input.otp !== undefined && confirmed === undefined) throw validationError('confirmRate');
    const otpVerified = await this.otp.verifyIfGiven(
      input.otp,
      confirmed,
      'fx:set',
      target,
      plan.flags,
    );
    requireCode(plan.flags, input.confirmRate === rate, otpVerified);

    const written = await this.repo.transaction((tx) =>
      writeFx(
        this.deps,
        tx,
        { pair, rate },
        (fresh) => {
          // The history moved after the code was sent: it confirmed other flags.
          if (otpVerified && fresh.flags !== plan.flags) {
            throw validationError('otp', 'OTP_MISMATCH');
          }
          requireCode(fresh.flags, input.confirmRate === rate, otpVerified);
        },
        {
          actor: { actorType: 'CLI', actorId: null },
          reason,
          ip: actor.ip,
          after: { operator: actor.operator, osUser: actor.osUser, otpVerified },
        },
      ),
    );
    const adminAction = await this.effects.adminAction(written.auditId);
    return { ...written, otpVerified, adminAction };
  }
}

/** Flags mean the owner confirms: the rate re-typed and the code verified (D-35 (e)). */
function requireCode(flags: string, retyped: boolean, otpVerified: boolean): void {
  if (flags === '') return;
  if (!retyped) throw validationError('confirmRate');
  if (!otpVerified) throw validationError('otp', 'OTP_REQUIRED');
}
