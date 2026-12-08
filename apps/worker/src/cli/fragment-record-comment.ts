// The text comment of a recorded link payload, as a TEMPLATE (owner 2026-12-02, Q-2): the parse
// layer's Ref binding and the count-in-comment rule need the comment's wording, but the payload is
// always redacted from the staging. The recorder therefore writes the decoded comment with the
// request id replaced (`Ref#<REQ_ID>`, or `Ref#<OTHER_REF>` for an id that is not the init's), and
// the staged summary still goes through the sanitizer and the leak check like every other value.
//
// The recorder carries no TON library (docs/suppliers/fragment.md §10), so this is a minimal BOC
// reader for exactly one shape: one root, ordinary cells, a "snake" of op-0 text (each cell's bytes,
// then its one reference). Anything else is null: the template is only a fact for a human to read.

const BOC_MAGIC = 0xb5ee9c72;
const MAX_CELLS = 32;
const MAX_TEXT_BYTES = 1_024;
const REQ_ID_MARK = '<REQ_ID>';
const OTHER_MARK = '<OTHER_REF>';

interface RawCell {
  readonly data: Buffer;
  readonly bits: number;
  readonly refs: readonly number[];
}

class Reader {
  at = 0;
  constructor(private readonly bytes: Buffer) {}

  uint(size: number): number {
    if (size < 1 || size > 4 || this.at + size > this.bytes.length) throw new RangeError('boc');
    let value = 0;
    for (let i = 0; i < size; i += 1) value = value * 256 + (this.bytes[this.at + i] ?? 0);
    this.at += size;
    return value;
  }

  take(size: number): Buffer {
    if (this.at + size > this.bytes.length) throw new RangeError('boc');
    const out = this.bytes.subarray(this.at, this.at + size);
    this.at += size;
    return out;
  }
}

/** The cells of a single-root BOC of ordinary cells, or null. */
function cellsOf(boc: Buffer): { readonly cells: RawCell[]; readonly root: number } | null {
  const r = new Reader(boc);
  if (r.uint(4) !== BOC_MAGIC) return null;
  const flags = r.uint(1);
  const hasIdx = (flags & 0x80) !== 0;
  const size = flags & 0x07;
  const offBytes = r.uint(1);
  const count = r.uint(size);
  const roots = r.uint(size);
  r.uint(size); // absent
  r.uint(offBytes); // total cell bytes
  if (roots !== 1 || count < 1 || count > MAX_CELLS) return null;
  const root = r.uint(size);
  if (hasIdx) r.take(count * offBytes);
  const cells: RawCell[] = [];
  for (let i = 0; i < count; i += 1) {
    const d1 = r.uint(1);
    const d2 = r.uint(1);
    // Exotic cells and stored hashes are never a plain comment.
    if ((d1 & 0x08) !== 0 || (d1 & 0x10) !== 0) return null;
    const refCount = d1 & 0x07;
    const data = r.take(Math.ceil(d2 / 2));
    let bits = Math.floor(d2 / 2) * 8;
    if (d2 % 2 === 1) {
      const last = data[data.length - 1] ?? 0;
      if (last === 0) return null;
      // The completion tag: the lowest set bit marks where the data ends.
      let trailing = 0;
      while (((last >> trailing) & 1) === 0) trailing += 1;
      bits = (data.length - 1) * 8 + (7 - trailing);
    }
    const refs: number[] = [];
    for (let j = 0; j < refCount; j += 1) refs.push(r.uint(size));
    cells.push({ data, bits, refs });
  }
  return root < count ? { cells, root } : null;
}

/** The op-0 comment text of a base64 BOC payload, or null. */
export function payloadCommentText(base64: string): string | null {
  try {
    const parsed = cellsOf(Buffer.from(base64.replace(/\s+/g, ''), 'base64'));
    if (parsed === null) return null;
    const parts: Buffer[] = [];
    let index: number | undefined = parsed.root;
    let first = true;
    let size = 0;
    for (let hops = 0; index !== undefined; hops += 1) {
      const cell: RawCell | undefined = parsed.cells[index];
      if (cell === undefined || hops > MAX_CELLS || cell.bits % 8 !== 0 || cell.refs.length > 1) {
        return null;
      }
      let bytes = cell.data.subarray(0, cell.bits / 8);
      if (first) {
        if (bytes.length < 4 || bytes.readUInt32BE(0) !== 0) return null;
        bytes = bytes.subarray(4);
        first = false;
      }
      size += bytes.length;
      if (size > MAX_TEXT_BYTES) return null;
      parts.push(bytes);
      index = cell.refs[0];
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(parts));
  } catch {
    return null;
  }
}

/**
 * Separators shown by their code point instead of `?` (format 7, owner 2026-12-08): the gap
 * between the product and the Ref, and the group separators a large count may carry. Each is one
 * fixed character, never part of a name, so naming it cannot leak anything; the adapter's comment
 * rule (ton/ton-comment.ts) is checked against exactly these.
 */
const NAMED_SEPARATORS: ReadonlySet<string> = new Set([
  '\u0009', // TAB
  '\u000a', // LINE FEED
  '\u000d', // CARRIAGE RETURN
  '\u002c', // COMMA
  '\u00a0', // NO-BREAK SPACE
  '\u2007', // FIGURE SPACE
  '\u2009', // THIN SPACE
  '\u202f', // NARROW NO-BREAK SPACE
]);

/** `<U+XXXX>`: a code point in the recorder's own notation. */
function codePointName(ch: string): string {
  const hex = (ch.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0');
  return `<U+${hex}>`;
}

/**
 * The comment with every `Ref#<id>` replaced (`<REQ_ID>` for the init's id, else `<OTHER_REF>`),
 * the separators above written as `<U+XXXX>`, and every other character outside
 * [A-Za-z0-9 #<>_.-] shown as `?` (SA L-4): what reaches the staging is the comment's form, never a
 * name or a symbol the leak check might miss. Digits stay: the count (`<N>`) is no secret.
 */
export function commentTemplate(text: string, reqId: string): string {
  return text
    .replace(/Ref#([A-Za-z0-9_-]+)/g, (_, id: string) =>
      id === reqId ? `Ref#${REQ_ID_MARK}` : `Ref#${OTHER_MARK}`,
    )
    .replace(/[^A-Za-z0-9 #<>_.-]/gu, (ch) => (NAMED_SEPARATORS.has(ch) ? codePointName(ch) : '?'));
}

/** The template of a payload's comment, or null when it is not a plain op-0 comment. */
export function payloadCommentTemplate(base64: string, reqId: string): string | null {
  const text = payloadCommentText(base64);
  return text === null ? null : commentTemplate(text, reqId);
}
