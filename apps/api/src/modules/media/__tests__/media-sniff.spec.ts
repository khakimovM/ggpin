import { sniffImage } from '../media-sniff';
import {
  HTML_AS_PNG,
  JPEG_1X1,
  PNG_1X1,
  SVG_WITH_SCRIPT,
  WEBP_LOSSLESS_1X1,
  WEBP_LOSSY_1X1,
  pngHeader,
  webpExtended,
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
