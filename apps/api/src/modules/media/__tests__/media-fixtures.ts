// Real, tiny pictures for the catalog picture tests (D-105): each decodes in a browser. Built as
// bytes here, not files, so no binary sits in git. Sizes as their headers say.
import { randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';

/** 1x1 PNG (RGBA). */
export const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
/** 1x1 baseline JPEG (grey). */
export const JPEG_1X1 =
  '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
/** 1x1 lossless WEBP (VP8L). */
export const WEBP_LOSSLESS_1X1 = 'UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
/** 1x1 lossy WEBP (VP8). */
export const WEBP_LOSSY_1X1 = 'UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';

/** A PNG header that claims the given size (the bytes after IHDR are not needed to sniff). */
export function pngHeader(width: number, height: number): Buffer {
  const bytes = Buffer.from(PNG_1X1, 'base64');
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
}

/** An extended WEBP (VP8X) header with the given canvas size. */
export function webpExtended(width: number, height: number): Buffer {
  const bytes = Buffer.alloc(30);
  bytes.write('RIFF', 0, 'ascii');
  bytes.writeUInt32LE(22, 4);
  bytes.write('WEBPVP8X', 8, 'ascii');
  bytes.writeUInt32LE(10, 16);
  bytes.writeUIntLE(width - 1, 24, 3);
  bytes.writeUIntLE(height - 1, 27, 3);
  return bytes;
}

/** An SVG with script: the reason SVG is never accepted. */
export const SVG_WITH_SCRIPT =
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(document.cookie)</script></svg>';
/** HTML whose name would end in .png: the extension never decides. */
export const HTML_AS_PNG = '<!doctype html><html><body><script>alert(1)</script></body></html>';

// Polyglots (SA L-2): a real picture with something a browser could read as another type.

/** A real PNG with an HTML page appended after its IEND chunk. */
export function pngWithTrailer(): Buffer {
  return Buffer.concat([Buffer.from(PNG_1X1, 'base64'), Buffer.from(HTML_AS_PNG, 'utf8')]);
}

/** A real PNG whose IHDR length field is not 13 (the size would be read from another chunk). */
export function pngWithLongIhdr(): Buffer {
  const bytes = Buffer.from(PNG_1X1, 'base64');
  bytes.writeUInt32BE(14, 8);
  return bytes;
}

/** A real PNG cut before IEND (its last chunk overruns the file). */
export function pngTruncated(): Buffer {
  const bytes = Buffer.from(PNG_1X1, 'base64');
  return bytes.subarray(0, bytes.length - 6);
}

/** A real lossless WEBP with an HTML page appended (the RIFF size no longer covers the file). */
export function webpWithTrailer(): Buffer {
  return Buffer.concat([
    Buffer.from(WEBP_LOSSLESS_1X1, 'base64'),
    Buffer.from(HTML_AS_PNG, 'utf8'),
  ]);
}

/** A real lossless WEBP whose RIFF size also counts an appended HTML page. */
export function webpWithCoveredTrailer(): Buffer {
  const bytes = webpWithTrailer();
  bytes.writeUInt32LE(bytes.length - 8, 4);
  return bytes;
}

/**
 * A new, still well-formed file of the same picture: 16 random bytes in a place the format allows
 * (a PNG tEXt chunk before IEND with its CRC, a JPEG COM segment after SOI, a WEBP chunk counted
 * in the RIFF size), so every e2e upload is a new sha256 that the sniff accepts.
 */
export function distinctPicture(base64: string): Buffer {
  const bytes = Buffer.from(base64, 'base64');
  const noise = Buffer.from(randomBytes(8).toString('hex'), 'ascii');
  if (bytes[0] === 0x89) {
    const data = Buffer.concat([Buffer.from('tEXt', 'ascii'), Buffer.from('k\0', 'ascii'), noise]);
    const chunk = Buffer.alloc(data.length + 8);
    chunk.writeUInt32BE(data.length - 4, 0);
    data.copy(chunk, 4);
    chunk.writeUInt32BE(crc32(data), data.length + 4);
    const iend = bytes.length - 12;
    return Buffer.concat([bytes.subarray(0, iend), chunk, bytes.subarray(iend)]);
  }
  if (bytes[0] === 0xff) {
    const com = Buffer.concat([Buffer.from([0xff, 0xfe, 0x00, noise.length + 2]), noise]);
    return Buffer.concat([bytes.subarray(0, 2), com, bytes.subarray(2)]);
  }
  const extra = Buffer.alloc(8 + noise.length);
  extra.write('XTRA', 0, 'ascii');
  extra.writeUInt32LE(noise.length, 4);
  noise.copy(extra, 8);
  const out = Buffer.concat([bytes, extra]);
  out.writeUInt32LE(out.length - 8, 4);
  return out;
}
