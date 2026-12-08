import { parseMajor, type FragmentProductKind } from '@repo/shared';
import type { z } from 'zod';
import type {
  FailedAnswer,
  FragmentFailure,
  FragmentParser,
  InitAnswer,
  LinkAnswer,
  RawAnswer,
  SearchAnswer,
} from './fragment-answers';
import {
  ErrorAnswerSchema,
  LinkSchema,
  PremiumInitSchema,
  PremiumLinkSchema,
  PremiumSearchFoundSchema,
  SearchFoundSchema,
  StarsInitSchema,
} from './fragment-parser-schemas';

// The parse layer of the real Fragment adapter (phase 5 S8 stage 2), built from the owner's
// recordings (fragment-parser-schemas.ts says which answers those are). Total: it never throws; an
// answer it does not recognise is FAILED/SHAPE, a well-formed `{"error": ...}` FAILED/DENIED.
//
// Telegram Stars (recorded 2026-11-30) and Telegram Premium (recorded 2026-12-07, sent with
// payment_method=ton). Premium's search, init and link are read with their own strict schemas; the
// comment of a Premium payload (months, Ref) is checked by the payout (fragment-payout-link.ts).
//
// Premium holders (owner's recording 2026-12-07): Fragment's search answer carries NO sign that
// the account already has Premium (search-premium-holder.json is the plain FOUND), and the init
// for such an account succeeded: Fragment does not block it, and the gift is ASSUMED to extend the
// running subscription — NOT verified (no gift was paid). This parser therefore never answers
// HAS_PREMIUM and never adds a PREMIUM_EXTENDS notice: it cannot tell, and does not guess. The
// adapter's paths for both (REFUSED HAS_PREMIUM, FOUND + PREMIUM_EXTENDS) stay for a parse layer
// that could, and are simply never reached with this one.

const failed = (failure: FragmentFailure): FailedAnswer => ({ kind: 'FAILED', failure });
const SHAPE = failed('SHAPE');

/** The products whose answers were recorded and are parsed here. */
const VERIFIED_KINDS: ReadonlySet<FragmentProductKind> = new Set(['STARS', 'PREMIUM']);

/** The JSON of a 200 answer, or undefined (another status, not JSON). */
function jsonOf(raw: RawAnswer): unknown {
  if (raw.status !== 200) return undefined;
  try {
    return JSON.parse(raw.body) as unknown;
  } catch {
    return undefined;
  }
}

/** The answer as `schema`, a DENIED for a well-formed error, else SHAPE. */
function read<T>(
  schema: z.ZodType<T>,
  raw: RawAnswer,
): { readonly ok: true; readonly data: T } | { readonly ok: false; readonly answer: FailedAnswer } {
  const json = jsonOf(raw);
  const parsed = schema.safeParse(json);
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    answer: ErrorAnswerSchema.safeParse(json).success ? failed('DENIED') : SHAPE,
  };
}

/** A TON decimal ("0.77") in nanotons through the shared money module; null when not positive. */
export function tonDecimalToNano(amount: string): bigint | null {
  try {
    const nano = parseMajor('TON', amount);
    return nano > 0n ? nano : null;
  } catch {
    return null;
  }
}

function search(kind: FragmentProductKind, raw: RawAnswer): SearchAnswer {
  if (!VERIFIED_KINDS.has(kind)) return SHAPE;
  const answer = read(kind === 'PREMIUM' ? PremiumSearchFoundSchema : SearchFoundSchema, raw);
  if (!answer.ok) return answer.answer;
  // `myself` only says whether the recipient is the session's own account: never the recipient.
  // No notices: Fragment says nothing about a running Premium subscription (header).
  const { recipient, name } = answer.data.found;
  return { kind: 'FOUND', recipient, displayName: name, notices: [] };
}

/** The init's request id and price, whichever product's schema read it. */
function initOf(data: { readonly req_id: string; readonly amount: string }): InitAnswer {
  const amountNano = tonDecimalToNano(data.amount);
  // SA parser item 2: the init price is required (the link's amount is compared with it).
  if (amountNano === null) return SHAPE;
  return { kind: 'OK', reqId: data.req_id, amountNano };
}

function init(kind: FragmentProductKind, raw: RawAnswer): InitAnswer {
  if (kind === 'STARS') {
    const answer = read(StarsInitSchema, raw);
    return answer.ok ? initOf(answer.data) : answer.answer;
  }
  if (kind === 'PREMIUM') {
    const answer = read(PremiumInitSchema, raw);
    return answer.ok ? initOf(answer.data) : answer.answer;
  }
  return SHAPE;
}

function link(kind: FragmentProductKind, raw: RawAnswer): LinkAnswer {
  if (!VERIFIED_KINDS.has(kind)) return SHAPE;
  const answer = read(kind === 'PREMIUM' ? PremiumLinkSchema : LinkSchema, raw);
  if (!answer.ok) return answer.answer;
  const { transaction, confirm_params: confirm } = answer.data;
  return {
    kind: 'OK',
    validUntilSec: transaction.validUntil,
    messages: transaction.messages.map((m) => ({
      address: m.address,
      amountNano: BigInt(m.amount),
      payloadBoc: m.payload,
    })),
    from: transaction.from,
    confirmId: confirm.id,
  };
}

/**
 * The verified parse layer of Telegram Stars and Premium (stage 2). `sameRecipient` is exact
 * equality: whether Fragment's `recipient` handle stays the same between two searches is not
 * recorded yet (docs/suppliers/fragment.md §9 question 1), and a difference fails the order with a
 * refund (RECIPIENT_CHANGED), never a payment to someone else.
 */
export const RECORDED_FRAGMENT_PARSER: FragmentParser = Object.freeze({
  verified: true,
  verifiedFor: (kind: FragmentProductKind): boolean => VERIFIED_KINDS.has(kind),
  search,
  init,
  link,
  sameRecipient: (stored: string, fresh: string): boolean => stored === fresh,
});
