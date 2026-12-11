// Real, tiny pictures for the catalog picture tests (D-105): each decodes in a browser. Built as
// bytes here, not files, so no binary sits in git. Sizes as their headers say.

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
