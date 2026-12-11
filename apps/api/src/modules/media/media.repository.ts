import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infra/prisma/prisma.service';

export interface StoredMedia {
  readonly mime: string;
  readonly bytes: Uint8Array;
}

/** The public read of the catalog pictures (D-105); the writes are the admin catalog's. */
@Injectable()
export class MediaRepository {
  constructor(private readonly prisma: PrismaService) {}

  findBySha256(sha256: string): Promise<StoredMedia | null> {
    return this.prisma.client.mediaAsset.findUnique({
      where: { sha256 },
      select: { mime: true, bytes: true },
    });
  }
}
