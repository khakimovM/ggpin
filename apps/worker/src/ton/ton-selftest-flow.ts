import type { WorkerConfig } from '../config/config.module';
import { bounceStep, notFoundProbe } from './ton-selftest-record-steps';
import {
  broadcastOnce,
  signStored,
  type SelftestDeps,
  type SelftestStep,
  type SelftestStepResult,
} from './ton-selftest-sign';
import { seqnoOf } from './ton-w5';

// The testnet self-test (plan S5 CLI, S12 step 1). It proves on the real testnet what the module
// takes from the W5 documentation, with value that never leaves our own key:
//  A. a signed message broadcast only AFTER its valid_until is not accepted: the transfer ends
//     EXPIRED (seqno unchanged, message not found) - the "provably not sent" proof of plan 6.5;
//  B. 0.01 TON to our own second wallet (subwallet 1, deployed on arrival, non-bounceable) is found
//     by its normalized external hash and ends CONFIRMED, with the seqno moved by exactly one.
// Both are SELFTEST rows of TonTransfer (no order) under the wallet lock and the same database
// fence as a payout. If A is not proven the EXPIRED proof must be switched off (plan 6.5), so B
// does not run. Mainnet is refused here as well as in the CLI.
// With `record` (S12, Q-15) a read-only NOT_FOUND_PROBE runs first and, after a passed B, a
// BOUNCE step (ton-selftest-record-steps.ts); the CLI stages what the gateway saw.

export {
  SELFTEST_AMOUNT_NANO,
  SELFTEST_SUBWALLET,
  type SelftestDeps,
  type SelftestStep,
  type SelftestStepResult,
} from './ton-selftest-sign';

/** Step A broadcasts this many chain seconds after valid_until. */
export const SELFTEST_LATE_SEC = 5;
const POLL_MS = 3_000;

export type SelftestConfig = Pick<WorkerConfig, 'NODE_ENV' | 'TON_NETWORK' | 'FULFILLMENT_DRY_RUN'>;

/** Why the self-test must not run with this config, or null. */
export function selftestRefusal(config: SelftestConfig): string | null {
  if (config.TON_NETWORK !== 'testnet') return 'TON_NETWORK must be testnet: mainnet is refused';
  if (config.FULFILLMENT_DRY_RUN) return 'FULFILLMENT_DRY_RUN must be false (a real testnet run)';
  if (config.NODE_ENV === 'production') return 'a testnet tool: NODE_ENV=production is refused';
  return null;
}

export interface SelftestOptions {
  /** `--record`: add the NOT_FOUND_PROBE and BOUNCE steps (S12, Q-15). */
  readonly record: boolean;
}

export interface SelftestReport {
  readonly ok: boolean;
  readonly steps: readonly SelftestStepResult[];
}

export class SelftestRefusedError extends Error {
  constructor(reason: string) {
    super(`ton self-test refused: ${reason}`);
    this.name = 'SelftestRefusedError';
  }
}

async function expiredProof(deps: SelftestDeps, keepAlive: () => Promise<unknown>) {
  const step: SelftestStep = 'EXPIRED_PROOF';
  const signed = await signStored(deps, step);
  if ('step' in signed) return signed;
  deps.say(`A: signed seqno ${String(signed.seqno)}; waiting for valid_until to pass`);
  for (;;) {
    const state = await deps.gateway.getAccountState(deps.wallet.address);
    if (state.chainTime > signed.validUntilSec + SELFTEST_LATE_SEC) break;
    await keepAlive();
    await deps.sleep(POLL_MS);
  }
  const taken = await broadcastOnce(deps, signed);
  const state = await deps.confirm.awaitOutcome(signed.transferId, keepAlive);
  const status = state?.transferStatus ?? null;
  const ok = status === 'EXPIRED';
  const sent = taken ? 'taken by sendBoc' : 'refused by sendBoc';
  return {
    step,
    ok,
    transferId: signed.transferId,
    status,
    note: ok
      ? `the late message (${sent}) was never accepted: EXPIRED is proven`
      : `NOT PROVEN (status ${String(status)}): switch the EXPIRED proof off (plan 6.5)`,
  };
}

async function transferStep(deps: SelftestDeps, keepAlive: () => Promise<unknown>) {
  const step: SelftestStep = 'TRANSFER';
  const signed = await signStored(deps, step);
  if ('step' in signed) return signed;
  deps.say(`B: signed seqno ${String(signed.seqno)}: 0.01 TON to our subwallet 1`);
  await broadcastOnce(deps, signed);
  const state = await deps.confirm.awaitOutcome(signed.transferId, keepAlive);
  const status = state?.transferStatus ?? null;
  const after = seqnoOf(await deps.gateway.getAccountState(deps.wallet.address), deps.wallet.own);
  const moved = after === signed.seqno + 1;
  const ok = status === 'CONFIRMED' && moved;
  return {
    step,
    ok,
    transferId: signed.transferId,
    status,
    note: ok
      ? 'found by its normalized hash, CONFIRMED, seqno moved by exactly one'
      : `NOT CONFIRMED (status ${String(status)}, seqno now ${String(after)})`,
  };
}

function said(deps: SelftestDeps, label: string, result: SelftestStepResult): SelftestStepResult {
  deps.say(`${label} ${result.ok ? 'PASS' : 'FAIL'}: ${result.note}`);
  return result;
}

/**
 * The probe is there for the recording only (lead decision after the delta review): whether
 * toncenter's answer is recognised is reported as `recorded` / `unrecognized`, never PASS/FAIL,
 * and it is not part of the verdict.
 */
function probed(deps: SelftestDeps, result: SelftestStepResult): SelftestStepResult {
  deps.say(`P ${result.ok ? 'recorded' : 'unrecognized'}: ${result.note}`);
  return result;
}

const reportOf = (steps: readonly SelftestStepResult[]): SelftestReport => ({
  ok: steps.filter((s) => s.step !== 'NOT_FOUND_PROBE').every((s) => s.ok),
  steps,
});

export async function runTonSelftest(
  deps: SelftestDeps,
  options: SelftestOptions = { record: false },
): Promise<SelftestReport> {
  if (deps.network !== 'testnet') throw new SelftestRefusedError('testnet only');
  const lease = await deps.lock.acquire();
  if (lease === null) throw new SelftestRefusedError('another sender holds the TON wallet lock');
  const keepAlive = () => lease.renew();
  const steps: SelftestStepResult[] = [];
  try {
    // A read only: it runs even when A fails, since its answer is what the recording is for.
    if (options.record) steps.push(probed(deps, await notFoundProbe(deps)));
    const a = said(deps, 'A', await expiredProof(deps, keepAlive));
    steps.push(a);
    if (!a.ok) return reportOf(steps);
    const b = said(deps, 'B', await transferStep(deps, keepAlive));
    steps.push(b);
    // The bounce sends value again: only after B proved the module confirms a plain transfer.
    if (options.record && b.ok) steps.push(said(deps, 'C', await bounceStep(deps, keepAlive)));
    return reportOf(steps);
  } finally {
    await lease.release();
  }
}
