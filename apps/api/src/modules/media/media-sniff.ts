import type { MediaMime } from '@repo/shared';

// What a picture really is, read from its own bytes (D-105): the magic number decides the type
// (a declared type or a file name never does), and the header gives the size in pixels without
// decoding the picture. Only PNG, JPEG and WEBP are recognised; anything else (SVG, HTML, GIF, a
// PNG signature on a text file that has no IHDR) is `null`, never a guess.
//
// Structure checks against polyglots (SA L-2): a PNG's IHDR is 13 bytes long and its chunks end
// exactly at IEND (nothing after it); a WEBP's RIFF size is the file's length minus 8. A JPEG is
// NOT refused for bytes after its EOI: phones store legitimate data there (the Multi-Picture
// Format's second image, motion-photo video), finding the real EOI means walking the entropy-coded
// scans, and a payload fits just as well inside a COM or APPn segment. What keeps any such bytes
// inert is how they are served: the stored type, `nosniff` and a sandboxing CSP (media.controller).

export interface SniffedImage {
  readonly mime: MediaMime;
  /** Pixels; 0 when the header carries no readable size (the caller refuses it). */
  readonly width: number;
  readonly height: number;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
  if (bytes.length < at + prefix.length) return false;
  return prefix.every((byte, index) => bytes[at + index] === byte);
}

function ascii(bytes: Uint8Array, at: number, text: string): boolean {
  return startsWith(
    bytes,
    [...text].map((char) => char.charCodeAt(0)),
    at,
  );
}

const u16be = (b: Uint8Array, at: number) => ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
const u16le = (b: Uint8Array, at: number) => (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, at: number) => u16le(b, at) | ((b[at + 2] ?? 0) << 16);
const u32le = (b: Uint8Array, at: number) => u16le(b, at) + u16le(b, at + 2) * 0x10000;
const u32be = (b: Uint8Array, at: number) => u16be(b, at) * 0x10000 + u16be(b, at + 2);

/**
 * True when the PNG's chunks (length, type, data, CRC) run from the signature to an IEND that ends
 * the file exactly: no chunk overruns the file and nothing follows IEND. The CRCs are not checked.
 */
function pngChunksEndAtIend(bytes: Uint8Array): boolean {
  let at: number = PNG_SIGNATURE.length;
  while (at + 12 <= bytes.length) {
    const next = at + 12 + u32be(bytes, at);
    if (next > bytes.length) return false;
    if (ascii(bytes, at + 4, 'IEND')) return next === bytes.length;
    at = next;
  }
  return false;
}

/** PNG: the signature, then a 13-byte IHDR first (width, height big-endian), chunks to IEND. */
function png(bytes: Uint8Array): SniffedImage | null {
  if (!startsWith(bytes, PNG_SIGNATURE) || !ascii(bytes, 12, 'IHDR') || bytes.length < 24) {
    return null;
  }
  if (u32be(bytes, 8) !== 13 || !pngChunksEndAtIend(bytes)) return null;
  return { mime: 'image/png', width: u32be(bytes, 16), height: u32be(bytes, 20) };
}

// SOF markers that carry the frame size: C0..CF except DHT (C4), JPG (C8) and DAC (CC).
const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);

/** JPEG: SOI (FF D8 FF), then walk the marker segments to the first start-of-frame. */
function jpeg(bytes: Uint8Array): SniffedImage | null {
  if (!startsWith(bytes, [0xff, 0xd8, 0xff])) return null;
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return { mime: 'image/jpeg', width: 0, height: 0 };
    const marker = bytes[at + 1] ?? 0;
    // Fill bytes, and the markers without a length (TEM, RSTn).
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2;
      continue;
    }
    // EOI or SOS before any frame: no size to read.
    if (marker === 0xd9 || marker === 0xda) break;
    const length = u16be(bytes, at + 2);
    if (length < 2) break;
    if (SOF.has(marker)) {
      if (at + 9 > bytes.length) break;
      return { mime: 'image/jpeg', width: u16be(bytes, at + 7), height: u16be(bytes, at + 5) };
    }
    at += 2 + length;
  }
  return { mime: 'image/jpeg', width: 0, height: 0 };
}

/**
 * WEBP: RIFF....WEBP whose RIFF size is exactly the rest of the file (nothing appended), then the
 * first chunk is VP8 (lossy), VP8L (lossless) or VP8X (extended).
 */
function webp(bytes: Uint8Array): SniffedImage | null {
  if (!ascii(bytes, 0, 'RIFF') || !ascii(bytes, 8, 'WEBP') || bytes.length < 30) return null;
  if (u32le(bytes, 4) !== bytes.length - 8) return null;
  const none = { mime: 'image/webp', width: 0, height: 0 } as const;
  if (ascii(bytes, 12, 'VP8 ')) {
    // Frame tag (3 bytes), start code 9D 01 2A, then 14-bit width and height.
    if (!startsWith(bytes, [0x9d, 0x01, 0x2a], 23)) return none;
    return {
      mime: 'image/webp',
      width: u16le(bytes, 26) & 0x3fff,
      height: u16le(bytes, 28) & 0x3fff,
    };
  }
  if (ascii(bytes, 12, 'VP8L')) {
    if (bytes[20] !== 0x2f) return none;
    const b1 = bytes[21] ?? 0;
    const b2 = bytes[22] ?? 0;
    const b3 = bytes[23] ?? 0;
    const b4 = bytes[24] ?? 0;
    return {
      mime: 'image/webp',
      width: 1 + (((b2 & 0x3f) << 8) | b1),
      height: 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6)),
    };
  }
  if (ascii(bytes, 12, 'VP8X')) {
    return { mime: 'image/webp', width: 1 + u24le(bytes, 24), height: 1 + u24le(bytes, 27) };
  }
  return none;
}

/** The picture's type and size by its bytes; null when it is not a PNG, JPEG or WEBP. */
export function sniffImage(bytes: Uint8Array): SniffedImage | null {
  return png(bytes) ?? jpeg(bytes) ?? webp(bytes);
}
