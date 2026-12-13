import {
  AdminBroadcastAudienceQuerySchema,
  AdminBroadcastDraftBodySchema,
  AdminBroadcastEmptyBodySchema,
  AdminBroadcastListQuerySchema,
  AdminBroadcastSendBodySchema,
} from '@repo/shared';
import { createZodDto } from 'nestjs-zod';

// The broadcast routes (docs/04 «Rassilka»): the shared strict Zod schemas, validated by the global
// ZodValidationPipe after the admin guards (shape errors only for a live session).
export class AdminBroadcastDraftBodyDto extends createZodDto(AdminBroadcastDraftBodySchema) {}
export class AdminBroadcastEmptyBodyDto extends createZodDto(AdminBroadcastEmptyBodySchema) {}
export class AdminBroadcastSendBodyDto extends createZodDto(AdminBroadcastSendBodySchema) {}
export class AdminBroadcastListQueryDto extends createZodDto(AdminBroadcastListQuerySchema) {}
export class AdminBroadcastAudienceQueryDto extends createZodDto(
  AdminBroadcastAudienceQuerySchema,
) {}
