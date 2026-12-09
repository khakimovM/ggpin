import { basechainRawAddress } from '@repo/shared';
import { z } from 'zod';

/**
 * K8: the hot wallet the worker signs with NOW, as the owner wrote it into the worker env too
 * (raw or user-friendly; kept raw). Not a secret (a public address). Read only by the owner CLI
 * `ton:wallet-rotated`, which closes the SENT_ELSEWHERE incidents only when the re-typed new
 * wallet IS this one and is not a compromised one. Optional: unset, that command refuses.
 */
export const tonWalletEnvShape = {
  TON_WALLET_ADDRESS: z
    .string()
    .transform((value, ctx) => {
      const raw = basechainRawAddress(value);
      if (raw !== null) return raw;
      ctx.addIssue({ code: 'custom', message: 'not a TON address of workchain 0' });
      return z.NEVER;
    })
    .optional(),
} as const;
