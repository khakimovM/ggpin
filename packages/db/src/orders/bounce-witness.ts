// The bounce the TON module recorded on an attempt (`response.ton.bounce`, phase 5 S5 / S9f) and
// its independent check (S12 gate, Q-13, docs/06 "Bounce'ni ikki manbada"). S5 writes BOUNCED on
// what ONE source (the primary provider) showed; the order reconciler then reads the return
// transaction at its (lt, hash) on the primary AND on every expiry witness (at least one) and adds
// `verifiedBy` to the very same fact. The owner's TON_BOUNCED refund is bound to a witnessed fact
// only (review-proof-binding.ts; the API refuses earlier, before the OTP is asked). No column and
// no migration: the fact lives in the attempt's JSON next to the bounce it verifies, and only the
// worker writes `response.ton` (the API and the admin panel read it).

/** `ton.bounce.verifiedBy`: how many witnesses listed the return transaction, and which one. */
export interface BounceWitnessing {
  /** Expiry witnesses (TON_EXPIRY_WITNESSES) that listed the return transaction; at least 1. */
  readonly witnesses: number;
  readonly returnTxHash: string;
  readonly returnLt: string;
  /** The database clock of the write (ISO). */
  readonly checkedAt: string;
}

export interface RecordedBounce {
  /** OUR transaction that sent the payout (the transfer's). */
  readonly txHash: string;
  readonly txLt: string;
  /** Our wallet's transaction that received the bounced value. */
  readonly returnTxHash: string;
  readonly returnLt: string;
  readonly returnedNanoTon: string;
  /** Null until the reconciler saw the return transaction on every source. */
  readonly verifiedBy: BounceWitnessing | null;
}

const HASH = /^[0-9a-f]{64}$/;
/** A logical time or an amount in nanoTON, as the facts keep them (decimal strings). */
const DECIMAL = /^(0|[1-9]\d{0,19})$/;

function field(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return Reflect.get(value, key);
}

function text(value: unknown, key: string, shape: RegExp): string | null {
  const read = field(value, key);
  return typeof read === 'string' && shape.test(read) ? read : null;
}

function witnessingOf(value: unknown): BounceWitnessing | null {
  const witnesses = field(value, 'witnesses');
  const returnTxHash = text(value, 'returnTxHash', HASH);
  const returnLt = text(value, 'returnLt', DECIMAL);
  const checkedAt = field(value, 'checkedAt');
  if (typeof witnesses !== 'number' || !Number.isSafeInteger(witnesses) || witnesses < 1) {
    return null;
  }
  if (returnTxHash === null || returnLt === null || typeof checkedAt !== 'string') return null;
  return { witnesses, returnTxHash, returnLt, checkedAt };
}

/**
 * The attempt's `ton.bounce` fact, read field by field (a malformed one is null). `verifiedBy` is
 * kept only when it is well formed AND names this very return transaction: a check of another
 * return transaction verifies nothing here.
 */
export function recordedBounceOf(response: unknown): RecordedBounce | null {
  const bounce = field(field(response, 'ton'), 'bounce');
  const txHash = text(bounce, 'txHash', HASH);
  const txLt = text(bounce, 'txLt', DECIMAL);
  const returnTxHash = text(bounce, 'returnTxHash', HASH);
  const returnLt = text(bounce, 'returnLt', DECIMAL);
  const returnedNanoTon = text(bounce, 'returnedNanoTon', DECIMAL);
  if (
    txHash === null ||
    txLt === null ||
    returnTxHash === null ||
    returnLt === null ||
    returnedNanoTon === null
  ) {
    return null;
  }
  const checked = witnessingOf(field(bounce, 'verifiedBy'));
  const verifiedBy =
    checked !== null && checked.returnTxHash === returnTxHash && checked.returnLt === returnLt
      ? checked
      : null;
  return { txHash, txLt, returnTxHash, returnLt, returnedNanoTon, verifiedBy };
}

/** The recorded bounce when at least one witness verified it; null otherwise (fail closed). */
export function witnessedBounceOf(response: unknown): RecordedBounce | null {
  const bounce = recordedBounceOf(response);
  return bounce?.verifiedBy === null ? null : bounce;
}
