import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service';

/**
 * The public read of the catalog pictures (D-105); the writes are the admin catalog's. The type is
 * read alone first (SA L-1): a request whose extension does not match never loads the bytes.
 */
@Injectable()
export class MediaRepository {
  constructor(private readonly prisma: PrismaService) {}

  async mimeOf(sha256: string): Promise<string | null> {
    const row = await this.prisma.client.mediaAsset.findUnique({
      where: { sha256 },
      select: { mime: true },
    });
    return row?.mime ?? null;
  }

  async bytesOf(sha256: string): Promise<Uint8Array | null> {
    const row = await this.prisma.client.mediaAsset.findUnique({
      where: { sha256 },
      select: { bytes: true },
    });
    return row?.bytes ?? null;
  }
}
