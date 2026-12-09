import type { Address, Transaction } from '@ton/core';
import { rawAddress } from './ton-address';
import { bouncedBodyEchoes, destinationBouncedOurs, isAccountOf, outsTo } from './ton-bounce-chain';
import type { TonTxRef } from './ton-gateway';
import { sameRef, txRef } from './ton-tx-scan';

// S12 gate (Q-13, docs/06 "Bounce'ni ikki manbada"): the bounce S5 / S9f recorded on what the
// PRIMARY source showed is checked by the primary source AND by every expiry witness (at least
// one). Each source must list, at the recorded (lt, hash) refs: OUR payout transaction, the
// payee's transaction that bounced it (when the fact names it) and our wallet's return
// transaction; and the three must form ONE chain (K4 review finding 1, ton-bounce-chain.ts): the
// return alone could be another order's bounce of the same amount to the same payee. A witness
// hands back transactions it parsed itself from the raw BoC (TonChainWitness contract, S9f audit
// I-4); the content is checked on every copy. No witness, a source that lists nothing there:
// NOT_FOUND / WITNESS_NOT_FOUND; the primary's own chain does not hold: NOT_A_RETURN; a witness
// lists the same refs with another content: WITNESS_DISAGREES (critical, the caller alerts).
// Nothing is written then, the order stays in review (fail closed). Pure: the caller reads.

/** What one source lists at the fact's refs (null: nothing, or another transaction, there). */
export interface BounceChainAt {
  readonly ours: Transaction | null;
  /** Null also when the fact names no destination transaction (an older fact). */
  readonly destination: Transaction | null;
  readonly returned: Transaction | null;
}

export interface BounceReturnEvidence {
  /** Our hot wallet (the transfer's wallet). */
  readonly wallet: Address;
  /** The payee our payout went to, which bounced the value back. */
  readonly payee: Address;
  /** Our transaction that sent the payout (the transfer's txLt / txHash). */
  readonly our: TonTxRef;
  /** The payee's transaction that bounced it; null for a fact written before it was recorded. */
  readonly destination: TonTxRef | null;
  /** The return transaction and the amount the bounce fact recorded. */
  readonly recorded: TonTxRef;
  readonly returnedNano: bigint;
  readonly primary: BounceChainAt;
  /** The same from every expiry witness, in TON_EXPIRY_WITNESSES order. */
  readonly witnesses: readonly BounceChainAt[];
}

export type BounceReturnWhy =
  'NO_WITNESS' | 'NOT_FOUND' | 'NOT_A_RETURN' | 'WITNESS_NOT_FOUND' | 'WITNESS_DISAGREES';

export type BounceReturnCheck =
  | { readonly kind: 'PROVEN'; readonly witnesses: number }
  | { readonly kind: 'NOT_PROVEN'; readonly why: BounceReturnWhy };

function notProven(why: BounceReturnWhy): BounceReturnCheck {
  return { kind: 'NOT_PROVEN', why };
}

/** The listed transaction is our wallet's receipt of the payee's bounce of the recorded amount. */
export function isRecordedReturn(tx: Transaction, e: BounceReturnEvidence): boolean {
  if (!isAccountOf(tx, e.wallet)) return false;
  if (tx.lt <= e.our.lt) return false;
  const info = tx.inMessage?.info;
  if (info?.type !== 'internal' || !info.bounced) return false;
  if (!info.dest.equals(e.wallet) || rawAddress(info.src) !== rawAddress(e.payee)) return false;
  return info.createdLt > e.our.lt && info.value.coins === e.returnedNano;
}

/** The source lists every transaction the fact names, each at its own (lt, hash). */
function listsAll(at: BounceChainAt, e: BounceReturnEvidence): boolean {
  if (at.ours === null || !sameRef(txRef(at.ours), e.our)) return false;
  if (at.returned === null || !sameRef(txRef(at.returned), e.recorded)) return false;
  if (e.destination === null) return true;
  return at.destination !== null && sameRef(txRef(at.destination), e.destination);
}

/** Our payout -> (the payee's bounce ->) the return: one chain, for THIS payout. */
export function provesChain(at: BounceChainAt, e: BounceReturnEvidence): boolean {
  const { ours, returned, destination } = at;
  if (ours === null || returned === null || !isAccountOf(ours, e.wallet)) return false;
  if (!isRecordedReturn(returned, e)) return false;
  const back = returned.inMessage;
  if (back?.info.type !== 'internal') return false;
  const outs = outsTo(ours, rawAddress(e.payee));
  if (e.destination !== null) {
    return (
      destination !== null &&
      destinationBouncedOurs({
        destination,
        payee: e.payee,
        wallet: e.wallet,
        outs,
        returnCreatedLt: back.info.createdLt,
        returnedNano: e.returnedNano,
      })
    );
  }
  // An older fact without the payee's transaction: the bounced body must echo our one payout's.
  const [out, ...more] = outs;
  return out !== undefined && more.length === 0 && bouncedBodyEchoes(back.body, out.body);
}

export function checkBounceReturn(e: BounceReturnEvidence): BounceReturnCheck {
  if (e.witnesses.length === 0) return notProven('NO_WITNESS');
  for (const [index, at] of [e.primary, ...e.witnesses].entries()) {
    const primary = index === 0;
    if (!listsAll(at, e)) return notProven(primary ? 'NOT_FOUND' : 'WITNESS_NOT_FOUND');
    if (!provesChain(at, e)) return notProven(primary ? 'NOT_A_RETURN' : 'WITNESS_DISAGREES');
  }
  return { kind: 'PROVEN', witnesses: e.witnesses.length };
}
