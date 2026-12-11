import { Module } from '@nestjs/common';
import { MediaController } from './media.controller';
import { MediaRepository } from './media.repository';
import { MediaService } from './media.service';

// The public read of the catalog pictures (D-105). The upload is an admin catalog write
// (modules/admin/catalog/admin-media.*); Prisma and config come from global modules.
@Module({
  controllers: [MediaController],
  providers: [MediaRepository, MediaService],
})
export class MediaModule {}
