import type { Address, Cell, Message, Transaction } from '@ton/core';
import { hashHex, rawAddress } from './ton-address';
import { bounceSentBack, processedOurMessage, type OutMessageFacts } from './ton-tx-facts';

// The links of a recorded bounce to OUR payout (K4 review finding 1). The return transaction alone
// (our wallet, inbound bounced, from the payee, the amount) does not say WHICH of our messages
// bounced: two payouts of one amount to one shared payee (Fragment) produce look-alike returns. So
// the chain is walked the way S5 found it (ton-late-reader.ts destination, ton-tx-facts.ts):
// our transaction's out message to the payee -> the payee's transaction that took exactly that
// message (inMsg.createdLt = out.createdLt), aborted, bounce phase ok -> its bounced message, whose
// createdLt is the return transaction's inbound createdLt. A fact written before the destination
// transaction's lt was recorded (no `destinationTxLt`) is bound by the bounced body instead: TON's
// bounce carries 0xFFFFFFFF and the first 256 bits of the original body (docs.ton.org, "Non-bounceable
// messages" / bounced message body); our payloads carry the order, so another order's bounce does not
// match. Pure: the caller reads the transactions.

/** 0xFFFFFFFF: the op of a bounced message body (classic format). */
const BOUNCED_OP = 0xffffffff;
/** The bounce echoes at most this many bits of the original body (no refs). */
const ECHO_BITS = 256;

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
 * The payee's transaction `destination` took OUR out message (one of `outs`, by createdLt), was
 * aborted, its bounce phase is ok, and the bounced message it sent our wallet is the very message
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

/** The bounced body is 0xFFFFFFFF + the first min(256, n) bits of the original body, nothing else. */
export function bouncedBodyEchoes(bounced: Cell, original: Cell): boolean {
  const back = bounced.beginParse();
  if (back.remainingRefs !== 0 || back.remainingBits < 32) return false;
  if (back.loadUint(32) !== BOUNCED_OP) return false;
  const sent = original.beginParse();
  const bits = Math.min(ECHO_BITS, sent.remainingBits);
  if (back.remainingBits !== bits) return false;
  return back.loadBits(bits).equals(sent.loadBits(bits));
}
