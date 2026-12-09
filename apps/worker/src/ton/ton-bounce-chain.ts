import type { Address, Message, Transaction } from '@ton/core';
import { hashHex, rawAddress } from './ton-address';
import { bounceSentBack, processedOurMessage, type OutMessageFacts } from './ton-tx-facts';

// The links of a recorded bounce to OUR payout (K4 review finding 1). The return transaction alone
// (our wallet, inbound bounced, from the payee, the amount) does not say WHICH of our messages
// bounced: two payouts of one amount to one shared payee (Fragment) produce look-alike returns. So
// the chain is walked the way S5 found it (ton-late-reader.ts destination, ton-tx-facts.ts):
// our transaction's out message to the payee -> the payee's transaction that took exactly that
// message (inMsg.createdLt = out.createdLt), aborted, bounce phase ok -> its bounced message, whose
// createdLt is the return transaction's inbound createdLt. There is NO weaker path: a fact written
// before the destination transaction's lt was recorded (no `destinationTxLt`) is never proven
// (LEGACY_FACT, ton-bounce-check.ts). The bounced body cannot stand in for the link: it echoes only
// the first 256 bits of our body, and a Fragment comment starts with the same product text for every
// order of that product (fragment-comment-rule.ts), so another order's bounce would match (delta
// review, K4). Pure: the caller reads the transactions.

/** Our transaction's internal out messages to `payee` (raw). */
export function outsTo(ours: Transaction, payee: string): Message[] {
  const found: Message[] = [];
  for (const message of ours.outMessages.values()) {
    if (message.info.type === 'internal' && rawAddress(message.info.dest) === payee) {
      found.push(message);
    }
  }
  return found;
}

function outFacts(message: Message): OutMessageFacts | null {
  const info = message.info;
  if (info.type !== 'internal') return null;
  return {
    dest: rawAddress(info.dest),
    valueNano: info.value.coins,
    bounce: info.bounce,
    createdLt: info.createdLt,
    bodyHash: hashHex(message.body.hash()),
  };
}

/** The account a transaction belongs to is `address` (Transaction.address is the account hash). */
export function isAccountOf(tx: Transaction, address: Address): boolean {
  return tx.address === BigInt(`0x${address.hash.toString('hex')}`);
}

/**
 * The payee's transaction `destination` took OUR out message (one of `outs`, by createdLt), has a
 * generic description that is `aborted` with `bouncePhase.type === 'ok'` (bounceSentBack), and the bounced message it sent our wallet is the very message
 * the return transaction received (createdLt and value).
 */
export function destinationBouncedOurs(input: {
  readonly destination: Transaction;
  readonly payee: Address;
  readonly wallet: Address;
  readonly outs: readonly Message[];
  readonly returnCreatedLt: bigint;
  readonly returnedNano: bigint;
}): boolean {
  const { destination, wallet } = input;
  if (!isAccountOf(destination, input.payee)) return false;
  const matching = input.outs
    .map(outFacts)
    .filter((out): out is OutMessageFacts => out !== null)
    .filter((out) => processedOurMessage(destination, wallet, out));
  if (matching.length !== 1) return false;
  const bounce = bounceSentBack(destination, wallet);
  return (
    bounce !== null &&
    bounce.createdLt === input.returnCreatedLt &&
    bounce.valueNano === input.returnedNano
  );
}
