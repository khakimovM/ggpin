import type { Address, Transaction } from '@ton/core';
import { rawAddress } from './ton-address';
import type { TonTxRef } from './ton-gateway';
import { sameRef, txRef } from './ton-tx-scan';

// S12 gate (Q-13, docs/06 "Bounce'ni ikki manbada"): the bounce S5 / S9f recorded on what the
// PRIMARY source showed is checked on its own return transaction, by the primary source AND by
// every expiry witness (at least one). Each must list, at the recorded (lt, hash), our wallet's
// transaction whose inbound message is the BOUNCED internal message from the payee, carrying
// exactly the recorded amount, created after our payout transaction. A witness hands back
// transactions it parsed itself from the raw BoC (TonChainWitness contract, S9f audit I-4), so the
// same (lt, hash) is the same content; the content is checked on every copy anyway. No witness, a
// source that lists nothing or something else there: NOT_PROVEN, nothing is written, the order stays
// in review (fail closed). Pure: the caller reads the sources.

export interface BounceReturnEvidence {
  /** Our hot wallet (the transfer's wallet). */
  readonly wallet: Address;
  /** The payee our payout went to (raw), which bounced the value back. */
  readonly payee: string;
  /** Our transaction that sent the payout: the bounce is created after it. */
  readonly ourTxLt: bigint;
  /** The return transaction and the amount the bounce fact recorded. */
  readonly recorded: TonTxRef;
  readonly returnedNano: bigint;
  /** What the primary source listed first AT `recorded`, or null. */
  readonly primary: Transaction | null;
  /** The same from every expiry witness, in TON_EXPIRY_WITNESSES order. */
  readonly witnesses: readonly (Transaction | null)[];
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
  if (tx.address !== BigInt(`0x${e.wallet.hash.toString('hex')}`)) return false;
  if (tx.lt <= e.ourTxLt) return false;
  const info = tx.inMessage?.info;
  if (info?.type !== 'internal' || !info.bounced) return false;
  if (!info.dest.equals(e.wallet) || rawAddress(info.src) !== e.payee) return false;
  return info.createdLt > e.ourTxLt && info.value.coins === e.returnedNano;
}

export function checkBounceReturn(e: BounceReturnEvidence): BounceReturnCheck {
  if (e.witnesses.length === 0) return notProven('NO_WITNESS');
  for (const [index, tx] of [e.primary, ...e.witnesses].entries()) {
    const primary = index === 0;
    if (tx === null || !sameRef(txRef(tx), e.recorded)) {
      return notProven(primary ? 'NOT_FOUND' : 'WITNESS_NOT_FOUND');
    }
    if (!isRecordedReturn(tx, e)) return notProven(primary ? 'NOT_A_RETURN' : 'WITNESS_DISAGREES');
  }
  return { kind: 'PROVEN', witnesses: e.witnesses.length };
}
