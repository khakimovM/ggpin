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
// Premium holders: Fragment answers them in two ways. By tginfo.me (unofficial, read 2026-12-16) a
// gifted or Fragment-bought Premium takes another gift on top, one bought in a store or @PremiumBot
// takes none until it ends.
// - The search refuses with PREMIUM_HOLDER_ERROR (owner's screen of 2026-12-16, seen in production
//   as a check that never succeeded): HAS_PREMIUM, so the customer is told why.
// - The holder recorded on 2026-12-07 was a plain FOUND with no sign of Premium, and its init
//   succeeded: the gift is ASSUMED to extend the running subscription, NOT verified. That answer
//   stays FOUND without a PREMIUM_EXTENDS notice: the parser cannot tell, and does not guess.

const failed = (failure: FragmentFailure): FailedAnswer => ({ kind: 'FAILED', failure });
const SHAPE = failed('SHAPE');

/** The products whose answers were recorded and are parsed here. */
const VERIFIED_KINDS: ReadonlySet<FragmentProductKind> = new Set(['STARS', 'PREMIUM']);

/** Fragment's words for an account that cannot be given Premium because it has it already. */
const PREMIUM_HOLDER_ERROR = 'this account is already subscribed to telegram premium';

/** Fragment's words for a username no account has (owner's screens of 2026-12-16, both products). */
const NOBODY_FOUND_ERROR = 'no telegram users found';

/** True only for that one sentence; letter case, spacing and the final full stop do not matter. */
function refusesWith(raw: RawAnswer, sentence: string): boolean {
  const refusal = ErrorAnswerSchema.safeParse(jsonOf(raw));
  if (!refusal.success) return false;
  const text = refusal.data.error.replace(/\s+/g, ' ').trim().toLowerCase();
  return text.replace(/\.$/, '') === sentence;
}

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
  if (refusesWith(raw, NOBODY_FOUND_ERROR)) return { kind: 'NOT_FOUND' };
  if (kind === 'PREMIUM' && refusesWith(raw, PREMIUM_HOLDER_ERROR)) return { kind: 'HAS_PREMIUM' };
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
