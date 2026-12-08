import { FRAGMENT_REF, readFragmentComment } from '../adapters/fragment/fragment-comment-rule';

// What the summary may say about a link payload's `Ref#` WITHOUT showing it (owner 2026-12-08,
// delta CR + SA L-7): its length, its character classes and what the adapter's own comment rule
// (fragment-comment-rule.ts, pure, no import) reads from the comment. No hash of the Ref is kept:
// a Ref is a handful of characters, so even a short hash of it could be reversed offline. Whether
// the Ref repeats is answered inside one run instead (--ref-repeat-check: two Refs compared in
// memory, only booleans written). The Ref itself never reaches the summary or the staging.

/** The letters of a Ref: lower case only, upper case only, both, or none (digits/`_`/`-` only). */
export type RefCase = 'lower' | 'upper' | 'mixed' | 'digits';

export interface RefFacts {
  readonly refLength: number;
  readonly refCharset: {
    readonly case: RefCase;
    readonly underscore: boolean;
    readonly hyphen: boolean;
  };
  /** What the adapter would read: product, count (null: unknown) and whether the Ref's shape passes. */
  readonly commentParse: {
    readonly product: string | null;
    readonly units: number | null;
    readonly refShapeOk: boolean;
  };
}

const REF_RUN = /Ref#([A-Za-z0-9_-]+)/g;
const REF_MARK = 'Ref#';

/** Exactly one `Ref#` mark in the whole text: the adapter's own count (fragment-comment-rule.ts). */
function oneRefMark(text: string): boolean {
  return text.indexOf(REF_MARK) === text.lastIndexOf(REF_MARK);
}

function caseOf(ref: string): RefCase {
  const lower = /[a-z]/.test(ref);
  const upper = /[A-Z]/.test(ref);
  if (lower && upper) return 'mixed';
  if (lower) return 'lower';
  if (upper) return 'upper';
  return 'digits';
}

/** Every `Ref#<id>` id of a comment, in order. */
function refsOf(text: string): string[] {
  return [...text.matchAll(REF_RUN)].map((m) => m[1] ?? '').filter((ref) => ref !== '');
}

/**
 * The comment's one Ref, for an in-memory comparison only (--ref-repeat-check); null without
 * exactly one. Never written, logged or hashed.
 */
export function singleRefOf(text: string | null): string | null {
  if (text === null || !oneRefMark(text)) return null;
  const refs = refsOf(text);
  return refs.length === 1 ? (refs[0] ?? null) : null;
}

/** The facts of the comment's first `Ref#`, or null when the text is not a comment or has none. */
export function refFacts(text: string | null): RefFacts | null {
  if (text === null) return null;
  const refs = refsOf(text);
  const [ref] = refs;
  if (ref === undefined) return null;
  const parsed = readFragmentComment(text);
  return {
    refLength: ref.length,
    refCharset: { case: caseOf(ref), underscore: ref.includes('_'), hyphen: ref.includes('-') },
    commentParse: {
      product: parsed?.product ?? null,
      units: parsed?.units ?? null,
      // Counted as the adapter counts: one `Ref#` mark in the text, then the Ref's shape.
      refShapeOk: oneRefMark(text) && FRAGMENT_REF.test(ref),
    },
  };
}
