import { Controller, Get, Param, Res } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ImmutablePublicCache } from '../../common/http/public-cache.decorator';
import { RawResponse } from '../../common/http/raw-response.decorator';
import { MediaService } from './media.service';

// Only the part of the Fastify reply this controller uses (fastify is a transitive dependency).
interface HeaderReply {
  header(name: string, value: string): unknown;
}

const MINUTE_MS = 60_000;
// A store page shows a picture per product and many Mini App users share one carrier IP (as the
// catalog, Q14); a browser or shared cache keeps each picture for a year, so few reach the API.
const MEDIA_RATE = { default: { limit: 600, ttl: MINUTE_MS } };

/**
 * The served picture's own policy: nothing in it may run or load anything (`sandbox`), the type is
 * the stored one and never sniffed, and it is shown, not downloaded. `same-site` lets the admin
 * panel's preview load it (helmet's default would be `same-origin`).
 */
const MEDIA_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'content-security-policy': "default-src 'none'; sandbox",
  'x-content-type-options': 'nosniff',
  'content-disposition': 'inline',
  'cross-origin-resource-policy': 'same-site',
});

// The catalog pictures (D-105, docs/04 «Rasmlar»): public, unenveloped bytes, immutable for a
// year (the URL is the content's SHA-256). The site serves them at `/media/*` (Caddy rewrites to
// `/api/v1/media/*`); `Product.imageUrl` holds that path.
@Controller('media')
@RawResponse()
@Throttle(MEDIA_RATE)
export class MediaController {
  constructor(private readonly media: MediaService) {}

  @ImmutablePublicCache()
  @Get(':file')
  async file(
    @Param('file') name: string,
    @Res({ passthrough: true }) reply: HeaderReply,
  ): Promise<Buffer> {
    const file = await this.media.file(name);
    for (const [header, value] of Object.entries(MEDIA_HEADERS)) reply.header(header, value);
    reply.header('content-type', file.mime);
    return file.bytes;
  }
}
