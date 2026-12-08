// The sanitizer of `ton:selftest --record` (S12, plan Q-15). The recording holds only what the
// testnet chain and toncenter answered: no request header (the API key travels only there), no
// mnemonic (the wallet object never hands its key out), no signed message. Even so, every
// address, hash and BOC is cut down before a file is written, and the written text is checked
// again (`recordLeaks`): a file that still holds a long token is withheld, never "fixed" quietly.
// Our own accounts are replaced by their ROLE (`<our-wallet>`, `<subwallet-1>`, ...: SA L-2), so
// no part of them is left; any other address or hash keeps 4 + 4 characters. Message texts
// (`message`, `text`: a comment anyone may have sent us) are kept as their length only (SA I-1).

/** One of our own values (every form of an address, a key) and the label that replaces it. */
export interface RecordRole {
  readonly label: string;
  readonly values: readonly string[];
}

/** Plain functions (no `this`), so each may be passed on alone. */
export interface RecordSanitizer {
  readonly text: (text: string) => string;
  readonly json: (value: unknown) => unknown;
  /** A response body: JSON walked as JSON, anything else as text. */
  readonly body: (body: string) => unknown;
}

/** A raw address `<workchain>:<64 hex>` anywhere in a text. */
const RAW_ADDRESS = /-?\d{1,3}:[0-9a-fA-F]{64}/g;
/**
 * A run of base64 / base64url / hex characters of 40 or more: a friendly address (48), a base64
 * hash (44), a hex hash or key (64), a BOC (longer). Numbers (lt, balances, fees) are digits only
 * and far shorter, so they stay.
 */
const LONG_TOKEN = /[A-Za-z0-9+/_-]{40,}={0,2}/g;
const HEX_64 = /^[0-9a-fA-F]{64}$/;
/** A dozen or more short lowercase words in a row: the look of a mnemonic (defence in depth). */
const WORD_RUN = /\b(?:[a-z]{3,8}\s+){11,}[a-z]{3,8}\b/;
/** Keys whose string value is free text from outside (a message comment): length only. */
const FREE_TEXT_KEYS = new Set(['message', 'text']);

const MAX_TEXT = 4_000;

function short(value: string): string {
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

function tokenLabel(token: string): string {
  if (HEX_64.test(token)) return `<hex:${short(token)}>`;
  const bare = token.replace(/=+$/, '');
  if (token.length === 44 && token.endsWith('=')) return `<hash:${short(bare)}>`;
  if (token.length === 48) return `<addr:${short(token)}>`;
  return `<blob:${String(token.length)} chars>`;
}

const escape = (value: string): string => value.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');

/** One case-insensitive pattern per role, longest value first (a raw address before its hex). */
function rolePatterns(roles: readonly RecordRole[]): Array<[RegExp, string]> {
  return roles
    .map((role): [RegExp, string] | null => {
      const values = role.values.filter((v) => v.length >= 8).sort((a, b) => b.length - a.length);
      return values.length === 0
        ? null
        : [new RegExp(values.map(escape).join('|'), 'gi'), `<${role.label}>`];
    })
    .filter((entry): entry is [RegExp, string] => entry !== null);
}

const blobOf = (bytes: number): string => `<blob:${String(bytes)} bytes>`;

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function recordSanitizer(roles: readonly RecordRole[] = []): RecordSanitizer {
  const patterns = rolePatterns(roles);
  const text = (input: string): string => {
    let out = input;
    for (const [pattern, label] of patterns) out = out.replace(pattern, label);
    out = out
      .replace(RAW_ADDRESS, (raw) => {
        const [workchain, hex] = raw.split(':');
        return `<addr:${workchain ?? '?'}:${short(hex ?? '')}>`;
      })
      .replace(LONG_TOKEN, tokenLabel);
    return out.length > MAX_TEXT ? `${out.slice(0, MAX_TEXT)}…<cut>` : out;
  };
  const json = (value: unknown): unknown => {
    if (typeof value === 'string') return text(value);
    if (typeof value === 'bigint') return value.toString();
    if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
    if (ArrayBuffer.isView(value)) return blobOf(value.byteLength);
    if (value instanceof ArrayBuffer) return blobOf(value.byteLength);
    if (Array.isArray(value)) return value.map(json);
    if (typeof value !== 'object') return null;
    // SA L-1: a class instance (an Address, a Cell, an Error) is never walked: its own fields
    // are not a shape the fixtures need, and a field could hold anything.
    if (!isPlainObject(value)) return '<object>';
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value)) {
      out[text(key)] =
        FREE_TEXT_KEYS.has(key) && typeof inner === 'string'
          ? `<text:${String(inner.length)} chars>`
          : json(inner);
    }
    return out;
  };
  const body = (input: string): unknown => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(input);
    } catch {
      return text(input);
    }
    return json(parsed);
  };
  return { text, json, body };
}

const plain = recordSanitizer();

/** One string with every address, hash and BOC replaced by a short label; capped in length. */
export const sanitizeRecordText = plain.text;
/** A JSON value walked whole (see recordSanitizer). */
export const sanitizeRecordJson = plain.json;
/** A response body: JSON walked as JSON, anything else as text. */
export const sanitizeRecordBody = plain.body;

/**
 * Why the final text must not be written (rule names only, never a value): a raw address, a long
 * token, a mnemonic-like run of words, or one of the caller's known values (our addresses and
 * public key in every form) that slipped through.
 */
export function recordLeaks(text: string, known: readonly string[]): string[] {
  const rules: string[] = [];
  if (new RegExp(RAW_ADDRESS.source).test(text)) rules.push('raw-address');
  if (new RegExp(LONG_TOKEN.source).test(text)) rules.push('long-token');
  if (WORD_RUN.test(text)) rules.push('word-run');
  const lower = text.toLowerCase();
  if (known.some((value) => value.length >= 8 && lower.includes(value.toLowerCase()))) {
    rules.push('known-value');
  }
  return rules;
}
