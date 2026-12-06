import {
  AdminTonBounceFactSchema,
  AdminTonLateDestinationFactSchema,
  AdminTonLateTxFactSchema,
  type AdminAttemptFacts,
  type AdminTonBounceFact,
  type AdminTonLateDestinationFact,
  type AdminTonLateFact,
  type AdminTonLateTxFact,
} from '@repo/shared';

// An attempt's `facts` as the admin order page shows them (docs/04 «Urinish facts», SA-M4): an
// ALLOWLIST projection the server builds field by field, never the stored JSON. The attempt's
// `request` (the provider handle it re-checked, the payload BOC) is never read here; of `response`
// only the TON facts the worker writes under `response.ton` (apps/worker ton-*.ts):
//   bounce          { txHash, txLt, feeNanoTon, returnTxHash, returnLt, returnedNanoTon, destinationTxHash }
//   lateBounce      the same fields + the classifier detail + orderStatus (S9f, D-78 (9))
//   expiry          { first: observation, second?: observation }  (observation.seqno, .atMs)
//   witnessConflict { detail, witness }
//   late            { from, outcome, via, txHash, txLt, feeNanoTon?, detail?, auditId?, ... }
//                   (ton-late-writes.ts confirmLate / notSentMark, ton-late-other.ts)
//   lateDestination { verdict, destTxHash, orderStatus }  (ton-late-writes.ts LATE_DESTINATION)
// Of a bounce only its five chain fields are shown, of `late` its outcome and OUR transaction, of
// `lateDestination` its verdict and the destination's transaction; anything that does not parse
// is `null` (fail closed: never a raw value). The payment target comes from the attempt's own TON
// transfer. A reader without `orders.cost` (SUPPORT, SA #1) gets every TON amount as `null`.

/** The attempt's own signed TON transfer (the payment target), when it has one. */
export interface FactsTransfer {
  readonly id: string;
  readonly extMsgHash: string;
  readonly toAddress: string;
  readonly amountNanoTon: bigint;
}

function objectAt(value: unknown, key: string): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const inner: unknown = Reflect.get(value, key);
  if (typeof inner !== 'object' || inner === null || Array.isArray(inner)) return null;
  return inner as Record<string, unknown>;
}

/** `response.ton`, or null when the attempt recorded no TON facts. */
export function tonFactsOf(response: unknown): Record<string, unknown> | null {
  return objectAt(response, 'ton');
}

/** A fact is recorded when its key holds anything but JSON null (the worker's own reading). */
function recorded(ton: Record<string, unknown> | null, key: string): boolean {
  if (ton === null) return false;
  const value: unknown = ton[key];
  return value !== undefined && value !== null;
}

/**
 * The five chain fields of a stored bounce, picked one by one; null when any is malformed (a
 * stored null amount too: the worker always writes it). The amount is hidden without `amounts`.
 */
function bounceOf(
  ton: Record<string, unknown> | null,
  key: string,
  amounts: boolean,
): AdminTonBounceFact | null {
  const fact = ton === null ? null : objectAt(ton, key);
  if (fact === null) return null;
  const picked = AdminTonBounceFactSchema.safeParse({
    txHash: fact['txHash'],
    txLt: fact['txLt'],
    returnTxHash: fact['returnTxHash'],
    returnLt: fact['returnLt'],
    returnedNanoTon: fact['returnedNanoTon'],
  });
  if (!picked.success || picked.data.returnedNanoTon === null) return null;
  return amounts ? picked.data : { ...picked.data, returnedNanoTon: null };
}

/** `late`: its outcome and OUR transaction it found, never its fee or the hint's ids. */
function lateOf(ton: Record<string, unknown> | null): AdminTonLateTxFact | null {
  const fact = ton === null ? null : objectAt(ton, 'late');
  if (fact === null) return null;
  const picked = AdminTonLateTxFactSchema.safeParse({
    outcome: fact['outcome'],
    txHash: fact['txHash'],
    txLt: fact['txLt'],
  });
  return picked.success ? picked.data : null;
}

/** `lateDestination`: the verdict and the destination's transaction (null when none was found). */
function lateDestinationOf(
  ton: Record<string, unknown> | null,
): AdminTonLateDestinationFact | null {
  const fact = ton === null ? null : objectAt(ton, 'lateDestination');
  if (fact === null) return null;
  const picked = AdminTonLateDestinationFactSchema.safeParse({
    verdict: fact['verdict'],
    destTxHash: fact['destTxHash'],
  });
  return picked.success ? picked.data : null;
}

const MAX_EPOCH_MS = 8_640_000_000_000_000;

/**
 * The FIRST expiry observation (the one a witness dispute may leave behind, phase 5 S5), shown
 * only when it names the attempt's own transfer and signed message: the worker counts any other
 * stored first as no first at all (audit L-3, `isFirstFor` in apps/worker ton-expiry.ts).
 */
function expiryOf(
  ton: Record<string, unknown> | null,
  transfer: FactsTransfer | null,
): { seqno: number; observedAt: string } | null {
  if (transfer === null) return null;
  const first = objectAt(ton === null ? null : objectAt(ton, 'expiry'), 'first');
  if (first === null) return null;
  if (first['transferId'] !== transfer.id || first['extMsgHash'] !== transfer.extMsgHash) {
    return null;
  }
  const seqno: unknown = first['seqno'];
  const atMs: unknown = first['atMs'];
  if (typeof seqno !== 'number' || !Number.isSafeInteger(seqno) || seqno < 0) return null;
  if (typeof atMs !== 'number' || !Number.isSafeInteger(atMs) || atMs < 0 || atMs > MAX_EPOCH_MS) {
    return null;
  }
  return { seqno, observedAt: new Date(atMs).toISOString() };
}

/** An expiry witness contradicted the chain source (`ton.witnessConflict` recorded). */
export function hasWitnessConflict(response: unknown): boolean {
  return recorded(tonFactsOf(response), 'witnessConflict');
}

/**
 * The late chain fact that contradicts the transfer's status. The facts that block the refund and
 * payout guards come first, in the order of TON_LATE_FACT_KEYS (packages/db payout-state.ts):
 * the destination aborted it or did not pay as signed, then it was found on the chain after it
 * was counted not sent. A late bounce (its value came back) blocks nothing, so it is shown only
 * when neither of them is recorded: the panel must never say "came back" where the guard refuses.
 */
export function lateFactOf(response: unknown): AdminTonLateFact | null {
  const ton = tonFactsOf(response);
  if (recorded(ton, 'lateDestination')) return 'LATE_DESTINATION';
  if (recorded(ton, 'late')) return 'LATE';
  if (recorded(ton, 'lateBounce')) return 'LATE_BOUNCE';
  return null;
}

/**
 * `facts` of one attempt: `ton` is null for an attempt with neither a transfer nor TON facts.
 * `amounts` is the reader's `orders.cost` (D-78 (10), SA #1): without it no TON amount is shown.
 */
export function attemptFacts(
  response: unknown,
  transfer: FactsTransfer | null,
  amounts: boolean,
): AdminAttemptFacts {
  const ton = tonFactsOf(response);
  if (ton === null && transfer === null) return { ton: null };
  return {
    ton: {
      toAddress: transfer?.toAddress ?? null,
      amountNanoTon: transfer === null || !amounts ? null : transfer.amountNanoTon.toString(),
      bounce: bounceOf(ton, 'bounce', amounts),
      expiry: expiryOf(ton, transfer),
      lateBounce: bounceOf(ton, 'lateBounce', amounts),
      late: lateOf(ton),
      lateDestination: lateDestinationOf(ton),
      witnessConflict: recorded(ton, 'witnessConflict'),
    },
  };
}
