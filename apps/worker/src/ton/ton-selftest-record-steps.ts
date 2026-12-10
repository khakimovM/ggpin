import { errorKind } from './ton-db-errors';
import { TonGatewayError } from './ton-gateway';
import {
  SELFTEST_SUBWALLET,
  broadcastOnce,
  signStored,
  type SelftestDeps,
  type SelftestStep,
  type SelftestStepResult,
  type SelftestTarget,
} from './ton-selftest-sign';
import { walletContractFor } from './ton-wallet';

// The two steps only `ton:selftest --record` adds (S12, plan Q-15, docs/06 L-1). Their point is
// the recording, not a verdict: the numbers the module still guesses are settled from what the
// testnet answered here.
//  NOT_FOUND_PROBE: one read, nothing signed. findResultTx for a message our wallet never created
//    (logical time 1) to our own subwallet 1: toncenter's real "not found" answer lands in
//    http.json. Null = the answer is recognised (`recorded`); a TonGatewayError = it is NOT
//    (`unrecognized`). Either way it is a recording, not part of the verdict (report.ok); the rule
//    is fixed only against the real not-found answers of B and C (docs/06, CR #1).
//  BOUNCE: 0.01 TON, bounceable and without a StateInit, to subwallet 2 of our own key, which is
//    never deployed: the empty account aborts the message (`aborted`, a skipped compute phase) and
//    the value comes back minus the bounce cost - the figure TON_BOUNCE_FEE_MAX_NANO was fixed by
//    (2026-12-10: 66_667 nanoTON kept, ceiling 0.01 TON; docs/06 S12).
//    The outcome comes from the module's own classifier (BOUNCED expected); SUSPECT or CONFIRMED is
//    recorded and reported, never retried.

/** Subwallet 2 of our own key: never deployed (no step ever carries its StateInit). */
export const SELFTEST_BOUNCE_SUBWALLET = 2;

const BOUNCE_TARGET: SelftestTarget = {
  subwallet: SELFTEST_BOUNCE_SUBWALLET,
  bounce: true,
  deployDestination: false,
};

/** A logical time our wallet never created a message at. */
const NEVER_CREATED_LT = 1n;

export async function notFoundProbe(deps: SelftestDeps): Promise<SelftestStepResult> {
  const step: SelftestStep = 'NOT_FOUND_PROBE';
  const destination = walletContractFor(
    deps.wallet.own.publicKey,
    deps.network,
    SELFTEST_SUBWALLET,
  ).address;
  const base = { step, transferId: null, status: null };
  try {
    const found = await deps.gateway.findResultTx(
      deps.wallet.address,
      destination,
      NEVER_CREATED_LT,
    );
    if (found === null) {
      return { ...base, ok: true, note: 'the "not found" answer is recognised (null)' };
    }
    return { ...base, ok: false, note: 'a transaction was returned for a message never created' };
  } catch (error) {
    const why = error instanceof TonGatewayError ? error.reason : errorKind(error);
    return {
      ...base,
      ok: false,
      note: `the "not found" answer is NOT recognised (${why}): see http.json`,
    };
  }
}

export async function bounceStep(
  deps: SelftestDeps,
  keepAlive: () => Promise<unknown>,
): Promise<SelftestStepResult> {
  const step: SelftestStep = 'BOUNCE';
  const signed = await signStored(deps, step, BOUNCE_TARGET);
  if ('step' in signed) return signed;
  deps.say(`C: signed seqno ${String(signed.seqno)}: 0.01 TON, bounceable, to empty subwallet 2`);
  await broadcastOnce(deps, signed);
  const state = await deps.confirm.awaitOutcome(signed.transferId, keepAlive);
  const status = state?.transferStatus ?? null;
  const ok = status === 'BOUNCED';
  return {
    step,
    ok,
    transferId: signed.transferId,
    status,
    note: ok
      ? 'aborted at the empty account and the value came back: BOUNCED (fees in chain.json)'
      : `NOT BOUNCED (status ${String(status)}): see chain.json`,
  };
}
