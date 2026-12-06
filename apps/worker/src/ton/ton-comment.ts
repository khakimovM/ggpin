import type { Cell } from '@ton/core';

// The text comment of a payment payload and its `Ref#<id>` (phase 5 S8 stage 2, D-82 (4)(a), SA
// I-1). A Fragment payment link's payload is a TON text comment: op = 0 (32 bits), then UTF-8 bytes
// in a "snake" (each cell's bytes, then its one reference). The comment names Fragment's request
// as `Ref#<req_id>`; binding that id to the request WE initiated is what ties the payment to our
// order (recipient, quantity, price), so a payload naming any other request is never signed.
//
// Read by the adapter (fragment-payout-link.ts) and again by the TON module right before signing
// (ton-order-sign-checks.ts), so it lives here, free of adapter code. Pure, total: anything that is
// not a plain op-0 comment is null (never a throw), the caller fails closed.

/** The longest comment we read; a payment comment is a few dozen bytes (the recorded one is 50 B). */
export const COMMENT_MAX_BYTES = 1_024;

const REF_MARK = 'Ref#';
/** A request id as Fragment writes it (the recorded one is 24 URL-safe characters). */
const REF_TOKEN = /^[A-Za-z0-9_-]+/;
const REF_TOKEN_MAX = 128;

/** The comment's text, or null: op ≠ 0, a split byte, a fork in the snake, too long, bad UTF-8. */
export function commentText(payload: Cell): string | null {
  try {
    let slice = payload.beginParse();
    if (slice.remainingBits < 32 || slice.loadUint(32) !== 0) return null;
    const parts: Buffer[] = [];
    let size = 0;
    for (;;) {
      if (slice.remainingBits % 8 !== 0) return null;
      const bytes = slice.loadBuffer(slice.remainingBits / 8);
      size += bytes.length;
      if (size > COMMENT_MAX_BYTES) return null;
      parts.push(bytes);
      if (slice.remainingRefs === 0) break;
      if (slice.remainingRefs > 1) return null;
      slice = slice.loadRef().beginParse();
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
  } catch {
    return null;
  }
}

/**
 * The one `Ref#<id>` of a comment, or null when there is none, more than one, or an empty id.
 * The id ends at the first character outside [A-Za-z0-9_-].
 */
export function commentRef(text: string): string | null {
  const at = text.indexOf(REF_MARK);
  if (at === -1 || text.indexOf(REF_MARK, at + REF_MARK.length) !== -1) return null;
  const token = REF_TOKEN.exec(text.slice(at + REF_MARK.length))?.[0];
  // The whole run is the id: a longer one is never cut down to a prefix that might match.
  return token === undefined || token.length > REF_TOKEN_MAX ? null : token;
}

/** Whether the payload is an op-0 comment whose one `Ref#` names exactly `reqId`. */
export function payloadNamesRequest(payload: Cell, reqId: string): boolean {
  const text = commentText(payload);
  if (text === null) return false;
  return commentRef(text) === reqId;
}
