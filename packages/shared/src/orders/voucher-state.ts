import { z } from 'zod';

/**
 * What a customer sees of a gift-card code (D-115). Names only: no response carries it yet, the
 * endpoints come with the card sale and go through docs/04 first.
 *
 * - PENDING: the order is paid, the code is not bought yet.
 * - READY: the code is stored for this order and nobody has opened it.
 * - REVEALED: the customer has opened it (`Voucher.revealedAt`); it stays readable to them.
 */
export const VOUCHER_STATES = ['PENDING', 'READY', 'REVEALED'] as const;
export const VoucherStateSchema = z.enum(VOUCHER_STATES);
export type VoucherState = z.infer<typeof VoucherStateSchema>;
