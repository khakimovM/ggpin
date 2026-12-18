import { AdminFxJumpLimitBodySchema, AdminFxSetBodySchema } from '@repo/shared';
import { createZodDto } from 'nestjs-zod';

export class AdminFxSetBodyDto extends createZodDto(AdminFxSetBodySchema) {}
export class AdminFxJumpLimitBodyDto extends createZodDto(AdminFxJumpLimitBodySchema) {}
