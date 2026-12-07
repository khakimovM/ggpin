// The TON part of the admin order page (docs/04 «Tafsilot», D-78 (9), SA #1): the attempt facts
// projection and the transfer rows. Split from admin-orders-schemas.ts (re-exported there) for the
// 300-line file limit.
import { z } from 'zod';
import { IsoDateTimeSchema, MinorUnitsStringSchema } from './admin-common-schemas';
import { ResourceIdSchema } from '../common-schemas';

const CountSchema = z.number().int().min(0);

export const ADMIN_TON_TRANSFER_STATUSES = [
  'SIGNED',
  'BROADCAST',
  'CONFIRMED',
  'ONCHAIN_FAILED',
  'EXPIRED',
  'CONSUMED_UNMATCHED',
  'BOUNCED',
] as const;

/** A TON transaction hash as the order page and the refund body carry it (lower-case hex). */
export const AdminTxHashSchema = z.string().regex(/^[0-9a-f]{64}$/);
const TxHashSchema = AdminTxHashSchema;
const LtSchema = z.string().regex(/^(0|[1-9]\d{0,19})$/);

/**
 * Our transaction whose value came back and the transaction that returned it: a bounce the
 * transfer recorded (`bounce`) or one found after it was CONFIRMED (`lateBounce`, D-78 (9)).
 * `returnedNanoTon` is null for a reader without `orders.cost` (SUPPORT, SA #1).
 */
export const AdminTonBounceFactSchema = z.strictObject({
  txHash: TxHashSchema,
  txLt: LtSchema,
  returnTxHash: TxHashSchema,
  returnLt: LtSchema,
  returnedNanoTon: MinorUnitsStringSchema.nullable(),
});
export type AdminTonBounceFact = z.infer<typeof AdminTonBounceFactSchema>;

/**
 * What the worker's late scan found (`response.ton.late`, apps/worker ton-late-writes.ts and
 * ton-late-other.ts): OUR transaction of a transfer counted not sent. `CONFIRMED` — it paid and
 * the transfer became CONFIRMED; `SUSPECT` — it was executed but paid nothing as signed;
 * `SEQNO_HELD` — it paid, but a live transfer holds the seqno; `OTHER_TRANSFER` — the owner's
 * hint showed this transfer's message on the chain. Its fee and the hint's ids are not shown.
 */
export const ADMIN_TON_LATE_OUTCOMES = [
  'CONFIRMED',
  'SUSPECT',
  'SEQNO_HELD',
  'OTHER_TRANSFER',
] as const;
export const AdminTonLateTxFactSchema = z.strictObject({
  outcome: z.enum(ADMIN_TON_LATE_OUTCOMES),
  txHash: TxHashSchema,
  txLt: LtSchema,
});
export type AdminTonLateTxFact = z.infer<typeof AdminTonLateTxFactSchema>;

/**
 * The destination of a CONFIRMED transfer aborted it without a bounce (`DESTINATION_ABORTED`)
 * or the transaction recorded on it did not pay as signed (`NOT_PAID`); `destTxHash` is null for
 * NOT_PAID (always), the destination's tx for DESTINATION_ABORTED (`response.ton.lateDestination`).
 */
export const ADMIN_TON_LATE_DESTINATION_VERDICTS = ['DESTINATION_ABORTED', 'NOT_PAID'] as const;
export const AdminTonLateDestinationFactSchema = z.strictObject({
  verdict: z.enum(ADMIN_TON_LATE_DESTINATION_VERDICTS),
  destTxHash: TxHashSchema.nullable(),
});
export type AdminTonLateDestinationFact = z.infer<typeof AdminTonLateDestinationFactSchema>;

/**
 * The late chain fact that contradicts a transfer's status (D-78 (9)): its message was found on
 * the chain after it was counted not sent (`LATE`), the destination aborted it or did not pay as
 * signed (`LATE_DESTINATION`), or its value came back after CONFIRMED (`LATE_BOUNCE`). When
 * several are recorded the server shows one, in the order LATE_DESTINATION > LATE > LATE_BOUNCE:
 * the first two block the refund and payout guards (TON_LATE_FACT_KEYS), a late bounce does not.
 */
export const ADMIN_TON_LATE_FACTS = ['LATE', 'LATE_DESTINATION', 'LATE_BOUNCE'] as const;
export type AdminTonLateFact = (typeof ADMIN_TON_LATE_FACTS)[number];

/**
 * What the panel shows of an attempt's stored JSON: an allowlist PROJECTION built by the server
 * (review SA-M4), never the JSON itself. `request` is not shown at all (it holds the
 * `recheckedProviderRef` and the payload BOC); of `response` only the TON facts the worker
 * recorded (S5: bounce, the first expiry observation of THIS transfer and message, a late bounce,
 * the late scan's find, the destination's verdict, a witness conflict). The payment target
 * (`toAddress`, `amountNanoTon`) is the attempt's own signed TON transfer row, never the
 * `request` instruction; null without a transfer. Amounts are null without `orders.cost`.
 */
export const AdminAttemptFactsSchema = z.strictObject({
  ton: z
    .strictObject({
      toAddress: z.string().max(128).nullable(),
      amountNanoTon: MinorUnitsStringSchema.nullable(),
      bounce: AdminTonBounceFactSchema.nullable(),
      expiry: z
        .strictObject({ seqno: z.number().int().min(0), observedAt: IsoDateTimeSchema })
        .nullable(),
      lateBounce: AdminTonBounceFactSchema.nullable(),
      late: AdminTonLateTxFactSchema.nullable(),
      lateDestination: AdminTonLateDestinationFactSchema.nullable(),
      witnessConflict: z.boolean(),
    })
    .nullable(),
});
export type AdminAttemptFacts = z.infer<typeof AdminAttemptFactsSchema>;

export const AdminTonTransferSchema = z.strictObject({
  id: ResourceIdSchema,
  attemptId: ResourceIdSchema,
  status: z.enum(ADMIN_TON_TRANSFER_STATUSES),
  network: z.enum(['mainnet', 'testnet']),
  walletAddress: z.string(),
  toAddress: z.string(),
  /** Both null for a reader without `orders.cost` (SUPPORT, SA #1); fee also before the chain. */
  amountNanoTon: MinorUnitsStringSchema.nullable(),
  feeNanoTon: MinorUnitsStringSchema.nullable(),
  seqno: CountSchema,
  validUntil: IsoDateTimeSchema,
  extMsgHash: z.string(),
  txHash: z.string().nullable(),
  txLt: MinorUnitsStringSchema.nullable(),
  /** tonviewer link built by the server for the network; null without a transaction. */
  explorerUrl: z.string().nullable(),
  confirmedAt: IsoDateTimeSchema.nullable(),
  createdAt: IsoDateTimeSchema,
  /**
   * An expiry witness contradicted the chain source for this transfer: whatever its status says,
   * it is never shown as "not sent" (phase 5 S5 review, D-78 (9)).
   */
  witnessConflict: z.boolean(),
  lateFact: z.enum(ADMIN_TON_LATE_FACTS).nullable(),
});
