import { hashHex } from './ton-address';
import type { TonPayRequest } from './ton-payout';
import type { StoreOrder } from './ton-transfer.repository';
import type { TonPayAddresses } from './ton-tokens';

/**
 * The order part of the signing request (kept apart so ton-sender.service.ts stays one readable
 * file). `payloadHash` is the same cell hash the signed transfer stores (ton-wallet), known before
 * signing so the signing transaction can check that no other order carries it (S8 delta).
 */
export function storeOrderOf(request: TonPayRequest, allowedTo: TonPayAddresses): StoreOrder {
  return {
    orderId: request.orderId,
    attemptId: request.attemptId,
    allowedTo,
    linkValidUntilSec: request.linkValidUntilSec ?? null,
    payloadHash: hashHex(request.payload.hash()),
  };
}
