// The rule a Fragment payment comment must follow (owner 2026-12-08), as a pure text function with
// NO import at all: the TON module's payload reader (ton/ton-comment.ts) and the money-free recorder
// (cli/fragment-record-ref.ts, whose import graph is held to Node built-ins and zod by
// fragment-record-safety.spec.ts) read comments with this one rule.
//
// The owner's recordings (2026-12-07; records 3 and 4 on 2026-12-09) show two forms:
//   "50 Telegram Stars ??Ref#<ref>", "1000 Telegram Stars ??Ref#<ref>" (linkPayloads.starsGift)
//   "Telegram Premium for 3 months ??Ref#<ref>"                       (linkPayloads.premiumGift)
//   "Telegram Premium for 6 months ??Ref#<ref>"   (record 4)
//   "Telegram Premium for 1 year ??Ref#<ref>"     (12 months; record 3)
// where `??` is a blank line and `<ref>` is Fragment's own reference, NOT the init's req_id. Two
// levels (CR #1 / SA M-1): the OUTER form (the product wording, one gap, exactly one well-shaped
// Ref, nothing else) decides whether the comment is known at all; null otherwise, and the adapter
// latches. The count inside it depends on the ORDER, so a count that cannot be read is
// `units: null`: only that order is held.

/** The two Fragment products, as the shared FragmentProductKind names them (kept local: no import). */
export type FragmentCommentProduct = 'STARS' | 'PREMIUM';

/** What a payment comment says: the product, its count (null: unreadable) and the Ref. */
export interface FragmentComment {
  readonly product: FragmentCommentProduct;
  readonly units: number | null;
  readonly ref: string;
}

/** A Fragment payment reference: its shape only (safe characters, bounded). */
export const FRAGMENT_REF = /^[A-Za-z0-9_-]{4,64}$/;
const REF = '([A-Za-z0-9_-]{4,64})';
/** The blank line between the product and the Ref (the recorder shows it as <U+000A><U+000A>). */
const GAP = '\\s{1,8}';
/** The count part of the outer form: a short run on one line (`.` stops at a line break). */
const PART = '(.{1,32}?)';
const STARS_OUTER = new RegExp('^' + PART + ' Telegram Stars' + GAP + 'Ref#' + REF + '$');
const PREMIUM_OUTER = new RegExp('^Telegram Premium for ' + PART + GAP + 'Ref#' + REF + '$');
/**
 * A Stars count that is read: plain digits, as recorded ("50"). Thousands groups with a comma or
 * an ASCII space ("1,000", "1 000") are read too (guessed, not recorded); anything else is not.
 */
const STARS_COUNT =
  /^(?:[1-9][0-9]{0,6}|[1-9][0-9]{0,2}(?:,[0-9]{3}){1,2}|[1-9][0-9]{0,2}(?: [0-9]{3}){1,2})$/;
/**
 * The Premium terms, word for word, all three recorded: "3 months", "6 months" and "1 year"
 * (= 12). Nothing else is read ("12 months", "1 years", "2 years", "1 month": no recording shows
 * them), so such a comment holds only its order (`units: null`).
 */
const PREMIUM_TERMS: ReadonlyMap<string, number> = new Map([
  ['3 months', 3],
  ['6 months', 6],
  ['1 year', 12],
]);
const REF_MARK = 'Ref#';

/** A comment's text in one of the two recorded outer forms, read; null for anything else. */
export function readFragmentComment(text: string): FragmentComment | null {
  // Exactly one Ref in the whole text: the count part may not hide a second one.
  if (text.indexOf(REF_MARK) !== text.lastIndexOf(REF_MARK)) return null;
  const stars = STARS_OUTER.exec(text);
  if (stars !== null) {
    const [, part = '', ref = ''] = stars;
    const units = STARS_COUNT.test(part) ? Number.parseInt(part.replace(/[, ]/g, ''), 10) : null;
    return { product: 'STARS', units, ref };
  }
  const premium = PREMIUM_OUTER.exec(text);
  if (premium !== null) {
    const [, part = '', ref = ''] = premium;
    return { product: 'PREMIUM', units: PREMIUM_TERMS.get(part) ?? null, ref };
  }
  return null;
}

/** How Fragment words a Premium term ("1 year" for 12); null for a term it is not known to sell. */
export function premiumTermWording(months: number): string | null {
  for (const [wording, term] of PREMIUM_TERMS) if (term === months) return wording;
  return null;
}
