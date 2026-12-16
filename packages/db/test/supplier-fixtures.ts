import type { AttemptStatus, Prisma } from '../src/index';
import { db } from './client';
import { moveAttempt, paidOrder } from './order-fixtures';

// Orders paid at a supplier without an idempotency key (D-108): an attempt without a TON transfer,
// born SENDING, that learns the supplier's own order id from its answer.

let counter = 0;
export const SUPPLIER_ADAPTER = 'SIM_GAMES';
export const supplierId = (): string => `SUP-${String(process.pid)}-${String(++counter)}`;

/** The supplier attempt of a PROCESSING order, SENDING and without an id. */
export function sendingAttempt(orderId: string, attemptNo = 1) {
  return db.fulfillmentAttempt.create({
    data: {
      orderId,
      attemptNo,
      adapter: SUPPLIER_ADAPTER,
      status: 'SENDING',
      request: { supplierSku: 'mlbb/86' },
      externalRef: `our-${orderId}-${String(attemptNo)}`,
      costMinor: 1_290_000n,
    },
  });
}

/** A PROCESSING order whose attempt is `status` and (unless null) carries the supplier's id. */
export async function supplierOrder(
  id: string | null = supplierId(),
  status: 'SENDING' | 'SENT' | 'UNKNOWN' = 'SENT',
) {
  const base = await paidOrder('PROCESSING');
  const sending = await sendingAttempt(base.order.id);
  const attempt = await db.fulfillmentAttempt.update({
    where: { id: sending.id },
    data: { status, ...(id === null ? {} : { supplierOrderId: id }) },
  });
  return { ...base, attempt };
}

/** The same, already NEEDS_REVIEW with its attempt UNKNOWN, as the worker leaves it. */
export async function supplierReview(id: string | null = supplierId()) {
  const base = await supplierOrder(id, 'SENT');
  const attempt = await moveAttempt(base.attempt.id, 'UNKNOWN');
  const order = await db.order.update({
    where: { id: base.order.id },
    data: { status: 'NEEDS_REVIEW', statusReason: 'CONFIRM_TIMEOUT' },
  });
  return { ...base, order, attempt };
}

/** The database's clock now, as the worker reads it before it asks the supplier. */
export async function databaseNow(): Promise<string> {
  const rows = await db.$queryRaw<{ ms: bigint }[]>`
    SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS "ms"`;
  return new Date(Number(rows[0]?.ms ?? 0n)).toISOString();
}

export interface SupplierProofRow {
  readonly adapter: string;
  readonly supplierOrderId: string | null;
}

export async function supplierProof(
  attempt: SupplierProofRow,
  status: 'COMPLETED' | 'FAILED' | 'REFUNDED',
) {
  return {
    kind: 'SUPPLIER_STATUS' as const,
    adapter: attempt.adapter,
    supplierOrderId: attempt.supplierOrderId ?? '',
    status,
    observedAt: await databaseNow(),
    reason: 'the supplier reported a final status',
  };
}

export const attemptOf = (id: string) => db.fulfillmentAttempt.findUniqueOrThrow({ where: { id } });

/** A raw move of the attempt, past the helpers: what the SQL guard alone must refuse. */
export const rawMove = (
  id: string,
  status: AttemptStatus,
  response: Prisma.InputJsonObject | undefined = undefined,
) =>
  db.fulfillmentAttempt.update({
    where: { id },
    data: { status, ...(response === undefined ? {} : { response }) },
  });
