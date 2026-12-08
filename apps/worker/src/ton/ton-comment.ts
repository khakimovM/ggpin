import type { Cell } from '@ton/core';
import {
  readFragmentComment,
  type FragmentComment,
} from '../adapters/fragment/fragment-comment-rule';

// The text comment of a Fragment payment payload (phase 5 S8 stage 2; binding rule of the owner,
// 2026-12-08, which replaces "Ref = init req_id" of D-82 (4)(a) / D-83 (4)). A Fragment payment
// link's payload is a TON text comment: op = 0 (32 bits), then UTF-8 bytes in a "snake" (each
// cell's bytes, then its one reference). What the text must say (product, count, one Ref) is the
// pure rule of adapters/fragment/fragment-comment-rule.ts, shared with the money-free recorder;
// this file only decodes the cell. The comment binds the payment to OUR order by its PRODUCT
// (kind + count, compared with the order by the caller); the Ref is read by its shape only and
// kept on the attempt; the link itself is bound to our request by `confirm_params.id`.
//
// Read by the adapter (fragment-payout-link.ts) and again by the TON module right before signing
// (ton-order-sign-checks.ts). Pure, total: anything that is not a plain op-0 comment of a recorded
// form is null (never a throw), the caller fails closed.

export {
  FRAGMENT_REF,
  readFragmentComment,
  type FragmentComment,
} from '../adapters/fragment/fragment-comment-rule';

/** The longest comment we read; a payment comment is a few dozen bytes (the recorded ones: 50, 65). */
export const COMMENT_MAX_BYTES = 1_024;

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

/** The payload's Fragment comment, or null when it is not an op-0 comment of a recorded form. */
export function fragmentComment(payload: Cell): FragmentComment | null {
  const text = commentText(payload);
  return text === null ? null : readFragmentComment(text);
}
