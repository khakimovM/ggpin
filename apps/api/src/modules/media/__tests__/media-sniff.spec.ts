import { sniffImage } from '../media-sniff';
import {
  HTML_AS_PNG,
  JPEG_1X1,
  PNG_1X1,
  SVG_WITH_SCRIPT,
  WEBP_LOSSLESS_1X1,
  WEBP_LOSSY_1X1,
  distinctPicture,
  pngHeader,
  pngTruncated,
  pngWithLongIhdr,
  pngWithTrailer,
  webpExtended,
  webpWithCoveredTrailer,
  webpWithTrailer,
} from './media-fixtures';

const b64 = (text: string) => Buffer.from(text, 'base64');
const utf8 = (text: string) => Buffer.from(text, 'utf8');

describe('sniffImage (D-105)', () => {
  it('reads the type and size of real PNG, JPEG and WEBP files from their bytes', () => {
    expect(sniffImage(b64(PNG_1X1))).toEqual({ mime: 'image/png', width: 1, height: 1 });
    expect(sniffImage(b64(JPEG_1X1))).toEqual({ mime: 'image/jpeg', width: 1, height: 1 });
    expect(sniffImage(b64(WEBP_LOSSLESS_1X1))).toEqual({
      mime: 'image/webp',
      width: 1,
      height: 1,
    });
    expect(sniffImage(b64(WEBP_LOSSY_1X1))).toEqual({ mime: 'image/webp', width: 1, height: 1 });
  });

  it('reads large sizes from the header', () => {
    expect(sniffImage(pngHeader(4096, 300))).toEqual({
      mime: 'image/png',
      width: 4096,
      height: 300,
    });
    expect(sniffImage(webpExtended(5000, 2))).toEqual({
      mime: 'image/webp',
      width: 5000,
      height: 2,
    });
  });

  it('never recognises SVG, HTML, GIF, empty or truncated data', () => {
    expect(sniffImage(utf8(SVG_WITH_SCRIPT))).toBeNull();
    expect(sniffImage(utf8(HTML_AS_PNG))).toBeNull();
    expect(sniffImage(utf8('GIF89a\u0001\u0000\u0001\u0000'))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
    // The PNG signature alone, then HTML: no IHDR, so not a PNG.
    const fake = Buffer.concat([b64(PNG_1X1).subarray(0, 8), utf8(HTML_AS_PNG)]);
    expect(sniffImage(fake)).toBeNull();
    // RIFF but not WEBP (a WAV header).
    expect(sniffImage(utf8('RIFF\u0000\u0000\u0000\u0000WAVEfmt                   '))).toBeNull();
  });

  it('refuses polyglots: data after a PNG IEND, a wrong IHDR length, a cut PNG (SA L-2)', () => {
    expect(sniffImage(pngWithTrailer())).toBeNull();
    expect(sniffImage(pngWithLongIhdr())).toBeNull();
    expect(sniffImage(pngTruncated())).toBeNull();
    // One byte after IEND is already a trailer.
    expect(sniffImage(Buffer.concat([b64(PNG_1X1), Buffer.from([0])]))).toBeNull();
  });

  it('refuses a WEBP whose RIFF size is not the file length minus 8 (SA L-2)', () => {
    expect(sniffImage(webpWithTrailer())).toBeNull();
    const short = b64(WEBP_LOSSY_1X1);
    short.writeUInt32LE(short.length - 9, 4);
    expect(sniffImage(short)).toBeNull();
    // The RIFF size covering the appended bytes is structurally a WEBP: served as image/webp with
    // nosniff and a sandbox CSP, as any bytes inside a chunk would be.
    expect(sniffImage(webpWithCoveredTrailer())).toEqual({
      mime: 'image/webp',
      width: 1,
      height: 1,
    });
  });

  it('the e2e variants of each picture (a random chunk inside) are still well-formed', () => {
    for (const [file, mime] of [
      [PNG_1X1, 'image/png'],
      [JPEG_1X1, 'image/jpeg'],
      [WEBP_LOSSLESS_1X1, 'image/webp'],
      [WEBP_LOSSY_1X1, 'image/webp'],
    ] as const) {
      const variant = distinctPicture(file);
      expect(variant.equals(b64(file))).toBe(false);
      expect(sniffImage(variant)).toEqual({ mime, width: 1, height: 1 });
    }
  });

  it('keeps a JPEG with bytes after its EOI (MPF / motion photos store data there)', () => {
    const withTrailer = Buffer.concat([b64(JPEG_1X1), Buffer.from([0xff, 0xd9, 0x00, 0x01])]);
    expect(sniffImage(withTrailer)).toEqual({ mime: 'image/jpeg', width: 1, height: 1 });
  });

  it('a JPEG without a frame header has no size (0 x 0, refused by the caller)', () => {
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xd9]))).toEqual({
      mime: 'image/jpeg',
      width: 0,
      height: 0,
    });
    expect(sniffImage(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x00]))).toEqual({
      mime: 'image/jpeg',
      width: 0,
      height: 0,
    });
  });
});
