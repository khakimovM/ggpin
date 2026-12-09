import { Inject, Injectable, Logger } from '@nestjs/common';
import { recordedBounceOf } from '@repo/db';
import { parseTonAddress } from './ton-address';
import type { TonTxRef } from './ton-gateway';
import { checkBounceReturn } from './ton-bounce-check';
import { TonLateReader } from './ton-late-reader';
import { TonLateRepository } from './ton-late.repository';
import { LateWriter, nothing, wait, type LateCheck } from './ton-late-writer';
import { bounceWitnessDisagreesNotice } from './ton-notices';
import { TonNotifier } from './ton-notifier';
import { TON_HOT_WALLET_ADDRESS, type TonHotWalletAddress } from './ton-tokens';

// The witness check of a recorded bounce (S12 gate, Q-13), one BOUNCED transfer per call, called
// by the order reconciler's late-facts step under `lock:order:{id}`. S5 (and a late bounce, S9f)
// writes BOUNCED on the primary source's word; here our payout, the payee's bounce (a fact
// without its ref is never proven: LEGACY_FACT) and the return transaction are read at their recorded (lt, hash) on the primary source
// and on every expiry witness (TonLateReader.bounceChainAtEverySource), the pure check binds them
// into one chain for THIS payout (ton-bounce-check.ts, K4 review finding 1), and a proven bounce gets `verifiedBy` on its fact
// (ton-late-bounce.ts witnessBounce). Only then can the owner's TON_BOUNCED proof refund the order
// (@repo/db review-proof-binding.ts). Nothing here signs, pays, moves money or changes a status.
// Results: WRITTEN (verified now); NOTHING (not eligible, already verified, no witness configured);
// WAIT (a source does not list it, or lists something else: looked at again next tick, never a
// negative fact, the order stays in review). A failed read is a WAIT (LateWriter.guarded). A witness
// that lists the same refs with another content (WITNESS_DISAGREES) is the owner's CRITICAL
// `tonBounceWitnessDisagrees` at once (refId = the transfer: one alert per transfer); a WAIT that
// lasts is the reconciler's grouped `tonBounceUnverified` (late-facts.step.ts).

@Injectable()
export class TonBounceWitness {
  private readonly logger = new Logger(TonBounceWitness.name);
  private readonly writer: LateWriter;

  constructor(
    private readonly repository: TonLateRepository,
    private readonly reader: TonLateReader,
    private readonly notifier: TonNotifier,
    @Inject(TON_HOT_WALLET_ADDRESS) private readonly wallet: TonHotWalletAddress,
  ) {
    this.writer = new LateWriter(repository, notifier, this.logger);
  }

  verify(transferId: string): Promise<LateCheck> {
    return this.writer.guarded(transferId, async () => {
      const transfer = await this.repository.read(transferId);
      const mine =
        transfer !== null &&
        transfer.purpose === 'ORDER' &&
        transfer.network === this.wallet.network &&
        transfer.walletAddress === this.wallet.rawAddress;
      if (!mine || transfer.status !== 'BOUNCED' || transfer.txLt === null) {
        return nothing('NOT_ELIGIBLE');
      }
      const bounce = recordedBounceOf(transfer.response);
      if (bounce === null) return nothing('NO_BOUNCE_FACT');
      if (bounce.verifiedBy !== null) return nothing('ALREADY');
      // No witness configured (dev, testnet): nothing can be verified, the owner cannot refund.
      if (this.reader.witnessCount === 0) return nothing('NO_WITNESS');
      const wallet = parseTonAddress(transfer.walletAddress, 'TonTransfer.walletAddress');
      // The fact must name the transfer's own payout transaction (written with it by S5 / S9f).
      if (bounce.txHash !== transfer.txHash || bounce.txLt !== transfer.txLt.toString()) {
        return nothing('NOT_ITS_PAYOUT');
      }
      const payee = parseTonAddress(transfer.toAddress, 'TonTransfer.toAddress');
      const our: TonTxRef = { lt: transfer.txLt, hash: bounce.txHash };
      const destination: TonTxRef | null =
        bounce.destinationTxLt === null || bounce.destinationTxHash === null
          ? null
          : { lt: BigInt(bounce.destinationTxLt), hash: bounce.destinationTxHash };
      const recorded = { lt: BigInt(bounce.returnLt), hash: bounce.returnTxHash };
      const returnedNano = BigInt(bounce.returnedNanoTon);
      const refs = { wallet, payee, ours: our, destination, returned: recorded };
      const check = checkBounceReturn({
        wallet,
        payee,
        our,
        destination,
        recorded,
        returnedNano,
        ...(await this.reader.bounceChainAtEverySource(refs)),
      });
      if (check.kind === 'NOT_PROVEN') {
        if (check.why === 'WITNESS_DISAGREES') {
          this.logger.error(`transfer ${transferId}: a witness disagrees about the bounce`);
          await this.notifier.send([bounceWitnessDisagreesNotice(transferId)]);
        } else {
          this.logger.warn(`transfer ${transferId}: bounce not verified (${check.why})`);
        }
        return wait(check.why);
      }
      return this.writer.write(
        transferId,
        {
          kind: 'BOUNCE_WITNESSED',
          returnTx: recorded,
          destinationTx: destination,
          returnedNano,
          witnesses: check.witnesses,
        },
        [],
      );
    });
  }
}
