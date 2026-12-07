// The evidence the owner gives for an order that a database restore brought back although it was
// delivered after the restore point (owner decision 2026-12-04, `order:deliver-after-restore`). The
// restore lost the attempt and transfer rows that proved the delivery, so the evidence comes from
// outside: the TON transaction that paid Fragment, or Fragment's own record of the request. It is
// re-created as ONE confirmed attempt (adapter RESTORE_EVIDENCE, externalRef = the evidence key);
// the unique (adapter, externalRef) makes one piece of evidence deliver one order only.
import { z } from 'zod';
import { NO_CONTROL_CHARS } from '../common-schemas';
import { TON_HASH_PATTERN } from './address-format';

/** `FulfillmentAttempt.adapter` of a re-created delivery (the SQL guards know this name). */
export const RESTORE_EVIDENCE_ADAPTER = 'RESTORE_EVIDENCE';
/** `AuditLog.action` of the delivery decided after a restore (the SQL checks read it). */
export const RESTORE_DELIVER_ACTION = 'ORDER_RESTORE_DELIVER';
/** `AuditLog.action` of the quarantine itself. */
export const RESTORE_QUARANTINE_ACTION = 'ORDER_RESTORE_QUARANTINE';

export const RESTORE_EVIDENCE_KINDS = ['TON_TX', 'FRAGMENT'] as const;
export type RestoreEvidenceKind = (typeof RESTORE_EVIDENCE_KINDS)[number];

// A Fragment reference: printable, no blanks (an id or the request ref Fragment shows), lowercase.
// Fragment's exact id format is not pinned yet (docs/06 S0b spike), so the key is folded to
// lowercase (security audit L-2): if Fragment's refs are case-sensitive, two refs that differ only in
// case collide and the second is refused (EVIDENCE_USED) — the safe side; one ref never delivers two.
const FRAGMENT_REF_PATTERN = /^[\x21-\x40\x5b-\x7e]{4,128}$/;
// base64 / base64url of 32 bytes: 43 characters, or 44 with one '=' of padding.
const TON_HASH_BASE64_PATTERN = /^[A-Za-z0-9+/_-]{43}=?$/;

export const RestoreEvidenceSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('TON_TX'), txHash: z.string().regex(TON_HASH_PATTERN) }),
  z.strictObject({
    kind: z.literal('FRAGMENT'),
    ref: z.string().regex(FRAGMENT_REF_PATTERN).regex(NO_CONTROL_CHARS),
  }),
]);
export type RestoreEvidence = z.infer<typeof RestoreEvidenceSchema>;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Plain code, no Buffer / atob: this package also runs in the browser. 43 characters carry 258
// bits; the last 2 must be zero, else two spellings would name the same 32 bytes.
function base64ToHex(value: string): string | null {
  const text = value.replace(/-/g, '+').replace(/_/g, '/').replace(/=$/, '');
  let bits = 0n;
  // The caller only passes text that TON_HASH_BASE64_PATTERN accepted, and after the url-safe
  // swap every character of it is in the alphabet, so indexOf never returns -1 here.
  for (const char of text) bits = (bits << 6n) | BigInt(BASE64_ALPHABET.indexOf(char));
  if ((bits & 3n) !== 0n) return null;
  return (bits >> 2n).toString(16).padStart(64, '0');
}

/**
 * The one stored spelling of a TON transaction hash: 64 lowercase hex digits. Accepts hex in any
 * case and base64 / base64url (as explorers show it); anything else is null.
 */
export function normalizeTonTxHash(raw: string): string | null {
  const text = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(text)) return text.toLowerCase();
  if (TON_HASH_BASE64_PATTERN.test(text)) return base64ToHex(text);
  return null;
}

/** The evidence from the CLI flags: exactly one of a TON hash or a Fragment reference. */
export function parseRestoreEvidence(input: {
  readonly tonTx?: string | undefined;
  readonly fragmentRef?: string | undefined;
}): RestoreEvidence | null {
  if ((input.tonTx === undefined) === (input.fragmentRef === undefined)) return null;
  if (input.tonTx !== undefined) {
    const txHash = normalizeTonTxHash(input.tonTx);
    return txHash === null ? null : { kind: 'TON_TX', txHash };
  }
  const parsed = RestoreEvidenceSchema.safeParse({
    kind: 'FRAGMENT',
    ref: input.fragmentRef?.trim().toLowerCase(),
  });
  return parsed.success ? parsed.data : null;
}

/** `FulfillmentAttempt.externalRef` of the re-created attempt: `ton:<hex>` or `fragment:<ref>`. */
export function restoreEvidenceKey(evidence: RestoreEvidence): string {
  return evidence.kind === 'TON_TX' ? `ton:${evidence.txHash}` : `fragment:${evidence.ref}`;
}
