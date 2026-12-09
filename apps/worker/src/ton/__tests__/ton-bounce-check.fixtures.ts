import { Address, type CommonMessageInfoInternal, type Message, type Transaction } from '@ton/core';
import { FAKE_BOUNCE_COST_NANO } from '../fake-ton.gateway';
import type { BounceChainAt, BounceReturnEvidence } from '../ton-bounce-check';
import { txRef } from '../ton-tx-scan';
import { ONE_TON, type LateChain } from './ton-late-chain.fixtures';

// The S12 bounce check's fixtures (K4): a payout on the in-memory chain and the three transactions
// of its bounce (ours, the payee's, our return), plus stubs that keep a transaction's (lt, hash)
// and change its content (a source that lists the same ref with something else in it).

export const RETURNED_NANO = ONE_TON - FAKE_BOUNCE_COST_NANO;

export interface Bounced {
  readonly ours: Transaction;
  readonly destination: Transaction;
  readonly returned: Transaction;
}

/** Pays the payee (its scenario decides) and returns the three transactions of that payout. */
export async function payout(chain: LateChain, comment?: string): Promise<Bounced> {
  const payee = Address.parseRaw(chain.payee);
  await chain.pay(comment === undefined ? {} : { comment });
  const destination = chain.last(payee);
  // The fake network delivers at once: a bounce's return lands right after our payout, so the
  // payout is our newest transaction with an EXTERNAL inbound message (the signed one), and the
  // return (when it bounced) is the newest of all. LateChain.pay's `tx` is the newest of all.
  const mine = chain.gateway.transactionsOf(chain.wallet.address);
  const ours = [...mine].reverse().find((tx) => tx.inMessage?.info.type === 'external-in');
  const returned = mine.at(-1);
  if (ours === undefined || returned === undefined) throw new Error('no transaction of ours');
  return { ours, destination, returned };
}

export function evidenceOf(
  chain: LateChain,
  b: Bounced,
  overrides: Partial<BounceReturnEvidence> = {},
): BounceReturnEvidence {
  const at: BounceChainAt = b;
  return {
    wallet: chain.wallet.address,
    payee: Address.parseRaw(chain.payee),
    our: txRef(b.ours),
    destination: txRef(b.destination),
    recorded: txRef(b.returned),
    returnedNano: RETURNED_NANO,
    primary: at,
    witnesses: [at],
    ...overrides,
  };
}

/** The same (lt, hash), another content: the inbound message's internal info patched. */
export function withInbound(
  tx: Transaction,
  patch: Partial<CommonMessageInfoInternal>,
): Transaction {
  const inbound = tx.inMessage;
  if (inbound?.info.type !== 'internal') throw new Error('no internal inbound message');
  const message: Message = { ...inbound, info: { ...inbound.info, ...patch } };
  return { ...tx, inMessage: message };
}

/** The same (lt, hash), another account or lt: a stub of a lying or broken source. */
export function withTx(tx: Transaction, patch: Partial<Transaction>): Transaction {
  return { ...tx, ...patch };
}
