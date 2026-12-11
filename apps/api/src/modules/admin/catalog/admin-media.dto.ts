import { AdminMediaUploadBodySchema } from '@repo/shared';
import { createZodDto } from 'nestjs-zod';

// The picture upload's body (D-105): the shared strict schema, validated by the global
// ZodValidationPipe after the admin guards (shape errors only for a live session).
export class AdminMediaUploadBodyDto extends createZodDto(AdminMediaUploadBodySchema) {}
