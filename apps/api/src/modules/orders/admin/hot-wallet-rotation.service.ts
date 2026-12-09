import { Inject, Injectable } from '@nestjs/common';
import { basechainRawAddress } from '@repo/shared';
import { checkedReason, validationError } from '../../../common/admin/admin-input';
import type { OtpAnswer } from '../../../common/admin/owner-otp/owner-otp';
import { OwnerOtpVerifier } from '../../../common/admin/owner-otp/owner-otp.verifier';
import { APP_CONFIG, type AppConfig } from '../../../config/config.module';
import { OrderAdminEffects } from './order-admin-effects';
import { asRefusal, retryOnDeadlock } from './order-admin-errors';
import {
  CLI_OWNER_AUDIT_ACTOR,
  OPERATOR_CHANNEL,
  assertOwnerChannel,
  checkedActor,
  type OperatorChannel,
} from './operator-channel';
import {
  TonWalletRotationRepository,
  type CompromiseState,
  type WalletIncident,
} from './hot-wallet-rotation.repository';

// `ton:wallet-rotated --new-wallet <address>` (K8, owner 2026-12-08). After a SENT_ELSEWHERE
// incident the worker signs nothing (apps/worker ton-wallet-compromise.ts). The owner replaced the
// keys and put the new wallet into the worker env (and this API env, TON_WALLET_ADDRESS); this
// command states it and closes EVERY open incident in one TON_WALLET_ROTATED audit row. Owner CLI
// channel only, a reason of at least ROTATION_REASON_MIN characters, the new wallet re-typed and
// the owner's bot code, always (bound to the new wallet and to the exact incident rows). Refused:
// a new wallet that is not TON_WALLET_ADDRESS, or that signed any incident's transfer (closed ones
// too). The worker still never signs with a compromised wallet (its own check).

/** The reason says what was replaced and how (keys, env, both containers). */
export const ROTATION_REASON_MIN = 20;

export interface RotationRequest {
  /** The new hot wallet as typed (raw or user-friendly). */
  readonly newWallet: string;
}

export interface RotationPreview {
  /** Raw. */
  readonly newWallet: string;
  readonly open: readonly WalletIncident[];
  readonly otpTarget: string;
  /** The incident rows the code closes, sorted: a row written after the code was sent is not. */
  readonly otpFlags: string;
}

export interface RotationInput extends RotationRequest {
  readonly confirmWallet?: string;
  readonly otp?: OtpAnswer;
  readonly reason: string;
  readonly operator: string;
  readonly ip?: string | null;
  readonly osUser?: string | null;
}

export interface RotationOutcome {
  /** False: nothing was open (a re-run), nothing written. */
  readonly applied: boolean;
  readonly auditId: string | null;
  readonly closedAuditIds: readonly string[];
  readonly adminAction: boolean;
}

const idsOf = (open: readonly WalletIncident[]): string[] => open.map((i) => i.auditId).sort();

@Injectable()
export class TonWalletRotationService {
  constructor(
    private readonly repo: TonWalletRotationRepository,
    private readonly otp: OwnerOtpVerifier,
    private readonly effects: OrderAdminEffects,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(OPERATOR_CHANNEL) private readonly channel: OperatorChannel,
  ) {}

  /** What would be closed; every refusal comes here, before a code is sent. */
  async preview(request: RotationRequest): Promise<RotationPreview> {
    assertOwnerChannel(this.channel);
    const newWallet = basechainRawAddress(request.newWallet);
    if (newWallet === null) throw validationError('newWallet', 'INVALID_ADDRESS');
    const state = await this.repo.state();
    this.assertUsable(newWallet, state);
    return {
      newWallet,
      open: state.open,
      otpTarget: `wallet ${newWallet}`,
      otpFlags: `close ${idsOf(state.open).join(',')}`,
    };
  }

  async rotate(input: RotationInput): Promise<RotationOutcome> {
    assertOwnerChannel(this.channel);
    const reason = checkedReason(input.reason);
    if (reason.length < ROTATION_REASON_MIN) throw validationError('reason', 'TOO_SHORT');
    const actor = checkedActor(input);
    const p = await this.preview(input);
    if (p.open.length === 0) {
      return { applied: false, auditId: null, closedAuditIds: [], adminAction: false };
    }
    if (basechainRawAddress(input.confirmWallet ?? '') !== p.newWallet) {
      throw validationError('confirmWallet', 'MISMATCH');
    }
    if (input.otp === undefined) throw validationError('otp', 'OTP_REQUIRED');
    await this.otp.verify(input.otp, {
      action: 'ton:wallet-rotated',
      amountTiyin: 0n,
      target: p.otpTarget,
      flags: p.otpFlags,
    });
    let written: { readonly auditId: string; readonly closed: readonly string[] };
    try {
      written = await retryOnDeadlock(() =>
        this.repo.transaction(async (tx) => {
          await this.repo.lockRotation(tx);
          const state = await this.repo.state(tx);
          this.assertUsable(p.newWallet, state);
          const closed = idsOf(state.open);
          // The incidents moved after the code was sent: it confirmed another set.
          if (closed.join(',') !== idsOf(p.open).join(',')) {
            throw validationError('otp', 'OTP_MISMATCH');
          }
          const audit = await this.repo.createRotation(tx, {
            newWallet: p.newWallet,
            before: {
              open: state.open.map((i) => ({
                auditId: i.auditId,
                orderId: i.orderId,
                transferId: i.transferId,
                walletAddress: i.walletAddress,
              })),
            },
            after: {
              newWalletAddress: p.newWallet,
              closedAuditIds: closed,
              operator: actor.operator,
              osUser: actor.osUser,
              otpVerified: true,
              actor: CLI_OWNER_AUDIT_ACTOR,
            },
            reason,
            ip: actor.ip,
          });
          return { auditId: audit.id, closed };
        }),
      );
    } catch (error) {
      throw asRefusal(error);
    }
    const adminAction = await this.effects.adminAction(written.auditId);
    return {
      applied: true,
      auditId: written.auditId,
      closedAuditIds: written.closed,
      adminAction,
    };
  }

  private assertUsable(newWallet: string, state: CompromiseState): void {
    const configured = this.config.TON_WALLET_ADDRESS;
    if (configured === undefined) throw validationError('TON_WALLET_ADDRESS', 'NOT_SET');
    if (newWallet !== configured) throw validationError('newWallet', 'NOT_CONFIGURED_WALLET');
    if (state.compromisedWallets.has(newWallet)) {
      throw validationError('newWallet', 'COMPROMISED_WALLET');
    }
  }
}
