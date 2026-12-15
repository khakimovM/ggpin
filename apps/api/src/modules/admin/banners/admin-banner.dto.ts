import { AdminBannerBodySchema, AdminBannerDeleteBodySchema } from '@repo/shared';
import { createZodDto } from 'nestjs-zod';

// The banner routes (docs/04 «Bannerlar»): the shared strict Zod schemas, validated by the global
// ZodValidationPipe after the admin guards (shape errors only for a live session).
export class AdminBannerBodyDto extends createZodDto(AdminBannerBodySchema) {}
export class AdminBannerDeleteBodyDto extends createZodDto(AdminBannerDeleteBodySchema) {}
