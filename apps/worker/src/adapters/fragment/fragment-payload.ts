import { Cell } from '@ton/core';
import { TonAddressError, parseOrderPayoutAddress, rawAddress } from '../../ton/ton-address';
import type { PayMessage } from './fragment-answers';

// The one TON message of a Fragment payment link, checked before it becomes an instruction (phase
// 5 S8, SA M-1 in part): the payee parses as a workchain-0 address, the amount is positive, and
// the payload is a small ordinary BOC — its length is bounded BEFORE it is decoded, it has one
// root, no exotic cell (a library or pruned cell is not a comment), a bounded depth and number
// of cells. What the payload SAYS (the product, its count, the Ref) is read by the payout
// (fragment-payout-link.ts) with ton/ton-comment.ts, the TON module's own reader.

/** The largest payload BOC (base64 characters) we decode: the TON instruction's own bound. */
export const PAYLOAD_BOC_MAX_CHARS = 8_192;
/** A comment with a reference tail is a few cells deep; past this it is not a payment comment. */
export const PAYLOAD_MAX_DEPTH = 8;
export const PAYLOAD_MAX_CELLS = 32;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

export interface CheckedMessage {
  /** Raw form, workchain 0. */
  readonly toAddress: string;
  /** The payload's cell hash (hex), as the TON module stores it. */
  readonly payloadHash: string;
}

/** The payload cell, or null for a BOC that is too big, not one root, exotic or too deep. */
export function checkedPayload(boc: string): Cell | null {
  if (boc.length === 0 || boc.length > PAYLOAD_BOC_MAX_CHARS || !BASE64.test(boc)) return null;
  let root: Cell;
  try {
    root = Cell.fromBase64(boc);
  } catch {
    return null;
  }
  if (root.depth() > PAYLOAD_MAX_DEPTH) return null;
  const seen: Cell[] = [];
  const queue: Cell[] = [root];
  for (let cell = queue.pop(); cell !== undefined; cell = queue.pop()) {
    if (cell.isExotic) return null;
    seen.push(cell);
    if (seen.length + queue.length > PAYLOAD_MAX_CELLS) return null;
    queue.push(...cell.refs);
  }
  return root;
}

/** The payee (raw, workchain 0) and the payload's hash; null for a message we cannot use. */
export function checkedMessage(message: PayMessage): CheckedMessage | null {
  if (message.amountNano <= 0n) return null;
  let toAddress: string;
  try {
    toAddress = rawAddress(parseOrderPayoutAddress(message.address, 'the Fragment payee'));
  } catch (error) {
    if (error instanceof TonAddressError) return null;
    throw error;
  }
  const payload = checkedPayload(message.payloadBoc);
  if (payload === null) return null;
  return { toAddress, payloadHash: payload.hash().toString('hex') };
}
