// K8 (2026-12-08): after the owner resolved a CONSUMED_UNMATCHED transfer as SENT_ELSEWHERE (value
// left the hot wallet to an address that is not ours, owner decision A3), the worker signs NOTHING
// (orders and the self-test alike) until the owner states, through the owner CLI
// `ton:wallet-rotated` (OWNER + bot code), that the keys were replaced by a new wallet. Both sides
// are AuditLog rows (append-only, no migration):
// - the incident: ORDER_REVIEW_RESOLVE whose `after.proof` is TON_UNMATCHED_RESOLVED / SENT_ELSEWHERE;
// - its closing: TON_WALLET_ROTATED (targetType TonWallet, actorType CLI) whose
//   `after.closedAuditIds` lists the incident rows it closes, by id (never "everything older than
//   me": an incident written while the owner was typing stays open).
// The worker reads both inside its signing transaction (apps/worker ton-wallet-compromise.ts). A
// transfer's wallet that was compromised is never signed with again, closed or not.
import { RAW_TON_ADDRESS_PATTERN } from './address-format';

/** `AuditLog.action` of the owner's statement that the compromised hot wallet was replaced. */
export const TON_WALLET_ROTATED_ACTION = 'TON_WALLET_ROTATED';
/** Its `AuditLog.targetType` (`targetId` = the new wallet, raw). */
export const TON_WALLET_AUDIT_TARGET = 'TonWallet';
/** The member of its `after` that lists the closed incident rows (AuditLog ids). */
export const ROTATION_CLOSED_KEY = 'closedAuditIds';

/** The proof `kind` / `finding` of an incident (review-proof.ts TonUnmatchedResolvedProof). */
export const COMPROMISE_PROOF_KIND = 'TON_UNMATCHED_RESOLVED';
export const COMPROMISE_FINDING = 'SENT_ELSEWHERE';

/**
 * The advisory lock (as `hashtextextended(key, 0)`, transaction-scoped) that serialises writing an
 * incident against signing (security audit L-2): the SENT_ELSEWHERE resolution takes it EXCLUSIVE
 * (packages/db needs-review-resolve.ts), the worker's signing transaction takes it SHARED right
 * before its incident check (apps/worker ton-wallet-compromise.ts). A signature that started
 * before the resolution commits first (the resolution waits for it); one that starts later waits
 * for the resolution and then reads its row (READ COMMITTED: a new snapshot per statement).
 * Advisory locks need no grants, so both roles (api, fulfillment) can take it.
 */
export const TON_COMPROMISE_LOCK_KEY = 'ton-wallet-compromise';

// A user-friendly address: 36 bytes (tag, workchain, 32-byte account, CRC16) in base64 or base64url.
const FRIENDLY_PATTERN = /^[A-Za-z0-9+/_-]{48}$/;
const TAG_BOUNCEABLE = 0x11;
const TAG_NON_BOUNCEABLE = 0x51;
const TAG_TESTNET = 0x80;

/** CRC16-XMODEM (poly 0x1021, init 0): the checksum of a user-friendly TON address. */
function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc;
}

function hexOf(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

// Plain code, no Buffer / atob: this package also runs in the browser. 48 characters are exactly
// 36 bytes (no padding); the caller passed only text FRIENDLY_PATTERN accepted.
function base64Bytes(text: string): Uint8Array {
  const out = new Uint8Array(36);
  const swapped = text.replace(/-/g, '+').replace(/_/g, '/');
  for (let group = 0; group < 12; group += 1) {
    let bits = 0;
    for (let i = 0; i < 4; i += 1) {
      bits = (bits << 6) | BASE64_ALPHABET.indexOf(swapped.charAt(group * 4 + i));
    }
    out[group * 3] = (bits >> 16) & 0xff;
    out[group * 3 + 1] = (bits >> 8) & 0xff;
    out[group * 3 + 2] = bits & 0xff;
  }
  return out;
}

/**
 * The stored (raw, lowercase) spelling of a basechain wallet address written raw or user-friendly
 * (either network flag, bounceable or not), or null for anything else: another workchain, a bad
 * checksum, a wrong length. Used where @ton/core is not a dependency (the owner CLI in apps/api);
 * the worker's own parser (@ton/core) is cross-checked against it in a worker test.
 */
export function basechainRawAddress(text: string): string | null {
  const value = text.trim();
  const raw = value.toLowerCase();
  if (RAW_TON_ADDRESS_PATTERN.test(raw)) return raw.startsWith('0:') ? raw : null;
  if (!FRIENDLY_PATTERN.test(value)) return null;
  const bytes = base64Bytes(value);
  const view = new DataView(bytes.buffer);
  const tag = view.getUint8(0) & ~TAG_TESTNET;
  if (tag !== TAG_BOUNCEABLE && tag !== TAG_NON_BOUNCEABLE) return null;
  if (view.getUint8(1) !== 0) return null;
  if (crc16(bytes.subarray(0, 34)) !== view.getUint16(34)) return null;
  return `0:${hexOf(bytes.subarray(2, 34))}`;
}

type JsonObject = { readonly [key: string]: unknown };

function objectOf(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonObject)
    : null;
}

/** An incident row as the owner CLI lists it: the audit row, its order and the transfer. */
export interface CompromiseIncident {
  readonly auditId: string;
  readonly orderId: string;
  /** null when the stored proof names none (never written so; such a row still blocks). */
  readonly transferId: string | null;
}

/** The incident an ORDER_REVIEW_RESOLVE row records, or null when its proof is no SENT_ELSEWHERE. */
export function compromiseIncidentOf(row: {
  readonly id: string;
  readonly targetId: string;
  readonly after: unknown;
}): CompromiseIncident | null {
  const proof = objectOf(objectOf(row.after)?.['proof']);
  if (proof?.['kind'] !== COMPROMISE_PROOF_KIND || proof['finding'] !== COMPROMISE_FINDING) {
    return null;
  }
  const transferId = proof['transferId'];
  return {
    auditId: row.id,
    orderId: row.targetId,
    transferId: typeof transferId === 'string' ? transferId : null,
  };
}

/** The incident rows a TON_WALLET_ROTATED row closes (`after.closedAuditIds`, strings only). */
export function rotationClosedIds(after: unknown): string[] {
  const list = objectOf(after)?.[ROTATION_CLOSED_KEY];
  return Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : [];
}
