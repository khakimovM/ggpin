import { AdminReasonOtpBodySchema } from '@repo/shared';
import { createZodDto } from 'nestjs-zod';

/** `{ reason, otp? }` of unblock and unfreeze: both always need the step-up code (K15 A-3). */
export class AdminReasonOtpBodyDto extends createZodDto(AdminReasonOtpBodySchema) {}
