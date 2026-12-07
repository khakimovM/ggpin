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
  SearchFoundSchema,
  StarsInitSchema,
} from './fragment-parser-schemas';

// The parse layer of the real Fragment adapter (phase 5 S8 stage 2), built from the owner's
// recording (fragment-parser-schemas.ts says which answers that is). Total: it never throws; an
// answer it does not recognise is FAILED/SHAPE, a well-formed `{"error": ...}` FAILED/DENIED.
//
// Telegram Stars only. Premium is NOT verified: its init answered `{"error":"Access denied"}` in
// both recordings (sent without payment_method=ton, fixed 2026-12-07) and no Premium link was ever
// recorded, so the adapter keeps Premium
// UNAVAILABLE (owner) and this parser answers SHAPE for every Premium call, should one be made.

const failed = (failure: FragmentFailure): FailedAnswer => ({ kind: 'FAILED', failure });
const SHAPE = failed('SHAPE');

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
  if (kind !== 'STARS') return SHAPE;
  const answer = read(SearchFoundSchema, raw);
  if (!answer.ok) return answer.answer;
  // `myself` only says whether the recipient is the session's own account: never the recipient.
  const { recipient, name } = answer.data.found;
  return { kind: 'FOUND', recipient, displayName: name, notices: [] };
}

function init(kind: FragmentProductKind, raw: RawAnswer): InitAnswer {
  if (kind !== 'STARS') return SHAPE;
  const answer = read(StarsInitSchema, raw);
  if (!answer.ok) return answer.answer;
  const amountNano = tonDecimalToNano(answer.data.amount);
  // SA parser item 2: the init price is required (the link's amount is compared with it).
  if (amountNano === null) return SHAPE;
  return { kind: 'OK', reqId: answer.data.req_id, amountNano };
}

function link(kind: FragmentProductKind, raw: RawAnswer): LinkAnswer {
  if (kind !== 'STARS') return SHAPE;
  const answer = read(LinkSchema, raw);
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
 * The verified parse layer of Telegram Stars (stage 2). `sameRecipient` is exact equality: whether
 * Fragment's `recipient` handle stays the same between two searches is not recorded yet
 * (docs/suppliers/fragment.md §9 question 1), and a difference fails the order with a refund
 * (RECIPIENT_CHANGED), never a payment to someone else.
 */
export const RECORDED_FRAGMENT_PARSER: FragmentParser = Object.freeze({
  verified: true,
  verifiedFor: (kind: FragmentProductKind): boolean => kind === 'STARS',
  search,
  init,
  link,
  sameRecipient: (stored: string, fresh: string): boolean => stored === fresh,
});
