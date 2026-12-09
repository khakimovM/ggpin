import { Inject, Injectable, Logger } from '@nestjs/common';
import { recordedBounceOf } from '@repo/db';
import { parseTonAddress } from './ton-address';
import { checkBounceReturn } from './ton-bounce-check';
import { TonLateReader } from './ton-late-reader';
import { TonLateRepository } from './ton-late.repository';
import { LateWriter, nothing, wait, type LateCheck } from './ton-late-writer';
import { TonNotifier } from './ton-notifier';
import { TON_HOT_WALLET_ADDRESS, type TonHotWalletAddress } from './ton-tokens';

// The witness check of a recorded bounce (S12 gate, Q-13), one BOUNCED transfer per call, called
// by the order reconciler's late-facts step under `lock:order:{id}`. S5 (and a late bounce, S9f)
// writes BOUNCED on the primary source's word; here the return transaction is read at its recorded
// (lt, hash) on the primary source and on every expiry witness (TonLateReader.atEverySource), the
// pure check decides (ton-bounce-check.ts), and a proven bounce gets `verifiedBy` on its fact
// (ton-late-bounce.ts witnessBounce). Only then can the owner's TON_BOUNCED proof refund the order
// (@repo/db review-proof-binding.ts). Nothing here signs, pays, moves money or changes a status.
// Results: WRITTEN (verified now); NOTHING (not eligible, already verified, no witness configured);
// WAIT (a source does not list it, or lists something else: looked at again next tick, never a
// negative fact, the order stays in review). A failed read is a WAIT (LateWriter.guarded).

@Injectable()
export class TonBounceWitness {
  private readonly logger = new Logger(TonBounceWitness.name);
  private readonly writer: LateWriter;

  constructor(
    private readonly repository: TonLateRepository,
    private readonly reader: TonLateReader,
    notifier: TonNotifier,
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
      const recorded = { lt: BigInt(bounce.returnLt), hash: bounce.returnTxHash };
      const returnedNano = BigInt(bounce.returnedNanoTon);
      const check = checkBounceReturn({
        wallet,
        payee: transfer.toAddress,
        ourTxLt: transfer.txLt,
        recorded,
        returnedNano,
        ...(await this.reader.atEverySource(wallet, recorded)),
      });
      if (check.kind === 'NOT_PROVEN') {
        this.logger.warn(`transfer ${transferId}: bounce not verified (${check.why})`);
        return wait(check.why);
      }
      return this.writer.write(
        transferId,
        { kind: 'BOUNCE_WITNESSED', returnTx: recorded, returnedNano, witnesses: check.witnesses },
        [],
      );
    });
  }
}
