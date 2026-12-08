import { NO_DELIVERY_REWARDS } from '../rewards/delivery-reward-effects';
import { TonChainReader } from './ton-chain-reader';
import { TonConfirmService } from './ton-confirm.service';
import type { TonChainWitness, TonGateway } from './ton-gateway';
import { TonNotifier, type NoticeQueue } from './ton-notifier';
import { TonOutcomeRepository } from './ton-outcome.repository';
import { TonScanCursorRepository } from './ton-scan-cursor.repository';
import type { TonTiming } from './ton-tokens';
import { TonTransferRepository, type PrismaHolder } from './ton-transfer.repository';
import type { TonWallet } from './ton-wallet';

// The confirm side of `ton:selftest` (plan S5 CLI, S12): the same services as the worker's TON
// module, built by hand on the gateway the CLI chose. With --record that gateway is the recording
// one, so every read the chain reader makes while it confirms A, B and C (findResultTx included)
// lands in chain.json / http.json. The CLI and its e2e test build it here, the same way.

export interface SelftestConfirmParts {
  readonly holder: PrismaHolder;
  readonly gateway: TonGateway;
  readonly wallet: TonWallet;
  readonly timing: TonTiming;
  readonly witnesses: readonly TonChainWitness[];
  /** Owner notices of the run: printed by the CLI, never queued. */
  readonly notices: NoticeQueue;
}

export interface SelftestConfirm {
  readonly transfers: TonTransferRepository;
  readonly confirm: TonConfirmService;
}

export function selftestConfirmService(parts: SelftestConfirmParts): SelftestConfirm {
  const transfers = new TonTransferRepository(parts.holder);
  const confirm = new TonConfirmService(
    transfers,
    new TonOutcomeRepository(parts.holder),
    new TonChainReader(parts.gateway, parts.wallet, parts.timing, parts.witnesses),
    // SELFTEST transfers belong to no order: nothing is ever delivered, no reward effects.
    new TonNotifier(parts.notices, NO_DELIVERY_REWARDS),
    parts.timing,
    // SELFTEST transfers have no attempt: their scan progress stays in this process's memory.
    new TonScanCursorRepository(parts.holder),
  );
  return { transfers, confirm };
}
