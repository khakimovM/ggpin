import { basechainRawAddress } from '@repo/shared';
import type { OtpAnswer } from '../../common/admin/owner-otp/owner-otp';
import { OwnerOtpIssuer } from '../../common/admin/owner-otp/owner-otp.issuer';
import {
  ROTATION_REASON_MIN,
  TonWalletRotationService,
} from '../../modules/orders/admin/hot-wallet-rotation.service';
import {
  ACTOR_OPTIONS,
  ACTOR_USAGE,
  actorOf,
  parse,
  report,
  required,
  type CliCommand,
} from './command';

const USAGE =
  `ton:wallet-rotated --new-wallet <address> ${ACTOR_USAGE}\n` +
  '   K8: after a SENT_ELSEWHERE resolution the worker signs NO TON payout and no self-test.\n' +
  '   Replace the keys first (new mnemonic, ton:encrypt-mnemonic), put the new wallet into\n' +
  '   worker.env AND api.env (TON_WALLET_ADDRESS), restart both, then run this: it closes every\n' +
  "   open SENT_ELSEWHERE incident. The new wallet is re-typed and the owner's code is always\n" +
  '   asked. Refused: a wallet other than TON_WALLET_ADDRESS, or one that signed any incident\n' +
  '   (the worker never signs with such a wallet anyway). Held orders: order:retry each one.\n' +
  `   The reason (at least ${String(ROTATION_REASON_MIN)} characters) says what was replaced.`;

/**
 * ton:wallet-rotated (K8). Lists the open incidents and the new wallet first; nothing open (a
 * re-run) asks nothing and writes nothing; otherwise the wallet is re-typed, the owner's code is
 * sent (bound to the wallet and the incident rows) and ONE transaction writes the closing row.
 */
export const TON_WALLET_ROTATED_COMMAND: CliCommand = {
  name: 'ton:wallet-rotated',
  summary: 'after SENT_ELSEWHERE: the keys were replaced, close the incidents (TON sends resume)',
  usage: USAGE,
  async run(ctx, argv) {
    const p = parse(argv, { ...ACTOR_OPTIONS, 'new-wallet': { type: 'string' } }, 0);
    const { reason, actor } = actorOf(ctx, p);
    const newWallet = required(p, 'new-wallet');
    const service = ctx.app.get(TonWalletRotationService);
    const preview = await service.preview({ newWallet });
    for (const incident of preview.open) {
      ctx.io.out(
        `open incident: audit ${incident.auditId} order ${incident.orderId} transfer ` +
          `${incident.transferId ?? '-'} wallet ${incident.walletAddress ?? '-'}`,
      );
    }
    report(ctx, { newWallet: preview.newWallet, open: preview.open.length });
    let confirmWallet: string | undefined;
    let otp: OtpAnswer | undefined;
    let done = (): Promise<void> => Promise.resolve();
    try {
      if (preview.open.length > 0) {
        confirmWallet = (await ctx.io.prompt('Re-type the new wallet address to confirm: ')).trim();
        // A wrong re-typed wallet sends no code: the service refuses it as it is. Compared as the
        // raw address (CR m5): the raw and user-friendly spellings of one wallet are the same.
        if (basechainRawAddress(confirmWallet) === preview.newWallet) {
          const issuer = ctx.app.get(OwnerOtpIssuer);
          const challenge = await issuer.issue({
            action: 'ton:wallet-rotated',
            amountTiyin: 0n,
            target: preview.otpTarget,
            flags: preview.otpFlags,
          });
          done = () => issuer.discard(challenge.challengeId);
          ctx.io.out(
            `A one-time code was sent to the owner's Telegram (valid ${String(challenge.expiresInSec / 60)} min).`,
          );
          const code = (await ctx.io.secret('Code from the bot (not shown): ')).trim();
          otp = { challengeId: challenge.challengeId, code };
        }
      }
      const result = await service.rotate({
        newWallet,
        reason,
        operator: actor.operator,
        ip: actor.ip ?? null,
        osUser: actor.osUser ?? null,
        ...(confirmWallet === undefined ? {} : { confirmWallet }),
        ...(otp === undefined ? {} : { otp }),
      });
      report(ctx, {
        applied: result.applied,
        audit: result.auditId,
        closed: result.closedAuditIds.length,
        alertQueued: result.adminAction,
      });
      if (result.applied) {
        ctx.io.err(
          'next: order:retry each order held WALLET_COMPROMISED (order:list --status HELD)',
        );
      }
    } finally {
      await done();
    }
  },
};
