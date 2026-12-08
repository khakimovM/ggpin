import type { TonTransferStatus } from '@repo/db';
import { coversPayout, parseMajor, type TonLimits } from '@repo/shared';
import { beginCell, type Address, type Cell } from '@ton/core';
import { rawAddress } from './ton-address';
import type { TonConfirmService } from './ton-confirm.service';
import { errorKind } from './ton-db-errors';
import type { TonGateway } from './ton-gateway';
import type { TonWalletLock } from './ton-lock';
import type { TonNetwork } from './ton-mnemonic';
import type { TonTransferRepository } from './ton-transfer.repository';
import { w5ViewOf } from './ton-w5';
import { walletContractFor, type TonWallet } from './ton-wallet';

// The parts every self-test step shares (plan S5 CLI, S12): its dependencies, its result, and one
// signed-and-stored SELFTEST transfer to a subwallet of our own key under the same database fence
// as a payout. A step never sends a message twice (broadcastOnce).

export const SELFTEST_AMOUNT_NANO = parseMajor('TON', '0.01');
/** Step B pays this subwallet (deployed on arrival, non-bounceable). */
export const SELFTEST_SUBWALLET = 1;

export interface SelftestDeps {
  readonly network: TonNetwork;
  readonly wallet: TonWallet;
  readonly gateway: TonGateway;
  readonly transfers: Pick<TonTransferRepository, 'signAndStore' | 'markBroadcast'>;
  readonly confirm: Pick<TonConfirmService, 'awaitOutcome'>;
  readonly lock: Pick<TonWalletLock, 'acquire'>;
  readonly limits: TonLimits;
  readonly feeReserveNano: bigint;
  readonly validSec: number;
  /** The database-vs-chain clock bound inside the signing transaction (`signLagMaxSec`). */
  readonly maxSignLagSec: number;
  readonly say: (line: string) => void;
  /** The pause between chain looks while step A's message expires. */
  readonly sleep: (ms: number) => Promise<void>;
}

/** NOT_FOUND_PROBE and BOUNCE run only with --record (ton-selftest-record-steps.ts). */
export type SelftestStep = 'NOT_FOUND_PROBE' | 'EXPIRED_PROOF' | 'TRANSFER' | 'BOUNCE';

export interface SelftestStepResult {
  readonly step: SelftestStep;
  readonly ok: boolean;
  readonly transferId: string | null;
  readonly status: TonTransferStatus | null;
  readonly note: string;
}

export interface Signed {
  readonly transferId: string;
  readonly boc: Buffer;
  readonly seqno: number;
  readonly validUntilSec: number;
}

/** Where a step pays: a subwallet of our own key, deployed by the message or left empty. */
export interface SelftestTarget {
  readonly subwallet: number;
  /** Bounceable: an empty account then aborts the message and sends the value back. */
  readonly bounce: boolean;
  /** The message carries the subwallet's StateInit (deploys it on arrival). */
  readonly deployDestination: boolean;
}

export const TRANSFER_TARGET: SelftestTarget = {
  subwallet: SELFTEST_SUBWALLET,
  bounce: false,
  deployDestination: true,
};

export const failed = (step: SelftestStep, note: string): SelftestStepResult => ({
  step,
  ok: false,
  transferId: null,
  status: null,
  note,
});

function selftestBody(): Cell {
  return beginCell().storeUint(0, 32).storeStringTail('self-test').endCell();
}

export async function signStored(
  deps: SelftestDeps,
  step: SelftestStep,
  target: SelftestTarget = TRANSFER_TARGET,
): Promise<Signed | SelftestStepResult> {
  const { wallet, network } = deps;
  const state = await deps.gateway.getAccountState(wallet.address);
  const view = w5ViewOf(state, wallet.own);
  if (!view.ready) return failed(step, `the wallet is not usable (${view.why})`);
  if (!coversPayout(state.balanceNano, SELFTEST_AMOUNT_NANO, deps.feeReserveNano)) {
    return failed(step, 'the wallet balance does not cover 0.01 TON plus TON_FEE_RESERVE_NANO');
  }
  const destination = walletContractFor(wallet.own.publicKey, network, target.subwallet);
  const to: Address = destination.address;
  const validUntilSec = state.chainTime + deps.validSec;
  const stored = await deps.transfers.signAndStore({
    order: null,
    network,
    walletAddress: wallet.rawAddress,
    toAddress: rawAddress(to),
    amountNano: SELFTEST_AMOUNT_NANO,
    seqno: view.seqno,
    validUntilSec,
    limits: deps.limits,
    chainTimeSec: state.chainTime,
    maxSignLagSec: deps.maxSignLagSec,
    sign: () =>
      wallet.sign({
        seqno: view.seqno,
        validUntilSec,
        to,
        amountNano: SELFTEST_AMOUNT_NANO,
        body: selftestBody(),
        bounce: target.bounce,
        deploy: view.deploy,
        ...(target.deployDestination ? { destinationInit: destination.init } : {}),
      }),
  });
  if (stored.kind !== 'STORED') return failed(step, `nothing was signed (${stored.kind})`);
  return {
    transferId: stored.transfer.id,
    boc: stored.signed.boc,
    seqno: view.seqno,
    validUntilSec,
  };
}

/** One sendBoc; true when the network took it. Nothing is ever sent twice. */
export async function broadcastOnce(deps: SelftestDeps, signed: Signed): Promise<boolean> {
  try {
    await deps.gateway.sendBoc(signed.boc);
  } catch (error) {
    deps.say(`sendBoc refused or failed (${errorKind(error)})`);
    return false;
  }
  await deps.transfers.markBroadcast(signed.transferId, null);
  return true;
}
