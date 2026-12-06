import { randomBytes } from 'node:crypto';
import { transitionOrder, type Prisma, type TonTransferStatus } from '@repo/db';
import type { PrismaService } from '../../../infra/prisma/prisma.service';
import { nextTestTelegramId } from '../../../config/__tests__/test-telegram-id';
import { VALID_UNTIL } from '../../../cli/__tests__/order-cli.fixtures';
import {
  insertPaidOrder,
  insertQuote,
  type OrdersCatalog,
} from '../../orders/__tests__/orders-e2e.fixtures';

// Orders for the admin orders read e2e (S10c), built only along the legal paths the database
// allows: Order(PAID) + PURCHASE, every status through transitionOrder, an attempt born SENDING
// for a PROCESSING order, its TON transfer born SIGNED, a partial refund as the S10f action will
// write it (the ORDER_REFUND audit row and its ADMIN_ACTION REFUND in one transaction). The
// attempt's request and response carry SENTINELS that the API must never return.

type Db = PrismaService['client'];
const hex = (n: number): string => randomBytes(n).toString('hex');
/**
 * 64 random hex characters with every 9th one a letter: never 16 digits in a row, which the read
 * scanner (admin-read.scan.ts `leaks`) takes for a card number. A random hash has such a run in
 * about 3% of draws, which made the scan flaky.
 */
const hex64 = (): string => hex(32).replace(/(.{8})./g, '$1a');

export const SENTINEL_REQUEST = 'SENTINEL-REQ-c10c';
export const SENTINEL_BOC = 'te6ccSENTINELBOC';
export const SENTINEL_RESPONSE = 'SENTINEL-RESP-c10c';
export const SENTINEL_SECRET = 'SENTINEL-TOKEN-c10c';
/** Secrets an adapter echoed into an attempt's error and a note of an order event (SA #4). */
export const SENTINEL_ERROR = 'SENTINEL-ERR-c10c';
export const SENTINEL_NOTE = 'SENTINEL-NOTE-c10c';
export const SENTINEL_CHAT = 'SENTINEL-CHAT-c10c';
export const SENTINELS = [
  SENTINEL_REQUEST,
  SENTINEL_BOC,
  SENTINEL_RESPONSE,
  SENTINEL_SECRET,
  SENTINEL_ERROR,
  SENTINEL_NOTE,
  SENTINEL_CHAT,
];

/** The stored recipient: the photo link and any key off the allowlist never reach the panel. */
export const STORED_RECIPIENT = {
  username: 'ro_someone',
  displayName: 'Some One',
  photoUrl: 'https://cdn.example.test/p.png',
  accessToken: SENTINEL_SECRET,
  chatId: SENTINEL_CHAT,
};

export async function ordersUser(db: Db): Promise<{ id: string; username: string }> {
  const username = `ro_${hex(5)}`;
  const user = await db.user.create({
    data: {
      telegramId: BigInt(nextTestTelegramId()),
      username,
      firstName: 'Orders',
      referralCode: `ro${hex(6)}`,
      wallet: { create: {} },
    },
    select: { id: true },
  });
  return { id: user.id, username };
}

async function move(db: Db, orderId: string, from: 'PAID' | 'QUEUED', to: 'QUEUED' | 'PROCESSING') {
  await db.$transaction((tx) => transitionOrder(tx, { orderId, from, to, actor: 'system' }));
}

/** A paid order walked to PROCESSING. */
export async function processing(db: Db, catalog: OrdersCatalog, userId: string): Promise<string> {
  const quote = await insertQuote(db, catalog, userId, { recipient: STORED_RECIPIENT });
  const { orderId } = await insertPaidOrder(db, quote);
  await move(db, orderId, 'PAID', 'QUEUED');
  await move(db, orderId, 'QUEUED', 'PROCESSING');
  return orderId;
}

/**
 * A HELD order whose row was written AFTER it entered HELD (CR #9): `updatedAt` moves 5 minutes
 * past the HELD event, so a queue or an alert that read `updatedAt` instead of the OrderEvent
 * would show another time.
 */
export async function heldOrder(db: Db, catalog: OrdersCatalog, userId: string): Promise<string> {
  const orderId = await processing(db, catalog, userId);
  await db.$transaction((tx) =>
    transitionOrder(tx, {
      orderId,
      from: 'PROCESSING',
      to: 'HELD',
      actor: 'system',
      reason: 'LOW_BALANCE',
    }),
  );
  const event = await db.orderEvent.findFirstOrThrow({
    where: { orderId, to: 'HELD' },
    select: { createdAt: true },
  });
  await db.order.update({
    where: { id: orderId },
    data: { updatedAt: new Date(event.createdAt.getTime() + 5 * 60_000) },
  });
  return orderId;
}

/** The transfer row the worker's facts name (its own id, message and transaction). */
export interface TransferRow {
  readonly id: string;
  readonly extMsgHash: string;
  readonly validUntilMs: number;
  readonly seqno: number;
  readonly txHash: string | null;
  readonly txLt: string | null;
}

export interface TonOrderOptions {
  readonly network: 'mainnet' | 'testnet';
  readonly transfer: Extract<TonTransferStatus, 'CONFIRMED' | 'EXPIRED' | 'BROADCAST' | 'BOUNCED'>;
  /** The TON facts the worker would have written under `response.ton`, about this transfer. */
  readonly ton: (transfer: TransferRow) => Prisma.InputJsonObject;
  readonly end: 'DELIVERED' | 'NEEDS_REVIEW';
  /** Why the order is NEEDS_REVIEW (default CONFIRM_TIMEOUT). */
  readonly reason?: 'CONFIRM_TIMEOUT' | 'ADAPTER_ERROR';
  /** The attempt's `error` and the note of the order's last event, as stored. */
  readonly error?: string;
  readonly note?: string;
}

export interface TonOrder {
  readonly orderId: string;
  readonly transferId: string;
  readonly txHash: string | null;
  readonly txLt: string | null;
}

/** The chain fields of a transfer seen on the chain (CHECK TonTransfer_chain_*). */
const onChain = () => ({
  txHash: hex64(),
  txLt: 48_123_456_000_000n,
  confirmedAt: new Date(),
  feeNanoTon: 5000n,
});

/**
 * Walks a SIGNED transfer along the database's machine: BOUNCED only from BROADCAST (while the
 * order is still PROCESSING), the others in one step.
 */
async function settle(db: Db, id: string, status: TonOrderOptions['transfer']) {
  if (status === 'BOUNCED') {
    await db.tonTransfer.update({ where: { id }, data: { status: 'BROADCAST' } });
  }
  const chain = status === 'CONFIRMED' || status === 'BOUNCED' ? onChain() : {};
  return db.tonTransfer.update({ where: { id }, data: { status, ...chain } });
}

/** An order paid with one TON transfer, ending DELIVERED or NEEDS_REVIEW. */
export async function tonOrder(
  db: Db,
  catalog: OrdersCatalog,
  userId: string,
  o: TonOrderOptions,
): Promise<TonOrder> {
  const orderId = await processing(db, catalog, userId);
  const toAddress = `0:${'c'.repeat(64)}`;
  const attempt = await db.fulfillmentAttempt.create({
    data: {
      orderId,
      attemptNo: 1,
      adapter: 'FRAGMENT',
      status: 'SENDING',
      request: {
        recheckedProviderRef: SENTINEL_REQUEST,
        ton: { toAddress, amountNano: '235000000', payloadBoc: SENTINEL_BOC },
      },
      externalRef: `ro-ref-${hex(6)}`,
    },
  });
  const created = await db.tonTransfer.create({
    data: {
      purpose: 'ORDER',
      attemptId: attempt.id,
      network: o.network,
      walletAddress: `0:${hex64()}`,
      seqno: 41,
      validUntil: VALID_UNTIL,
      toAddress,
      amountNanoTon: 235_000_000n,
      // One payload = one order (D-82): a live ORDER transfer's payload hash is unique
      // (TonTransfer_order_payloadHash_active_key), so every order of a test gets its own.
      payloadHash: hex64(),
      extMsgHash: hex64(),
      bocBase64: SENTINEL_BOC,
      status: 'SIGNED',
    },
  });
  const transfer = await settle(db, created.id, o.transfer);
  const row: TransferRow = {
    id: transfer.id,
    extMsgHash: transfer.extMsgHash,
    validUntilMs: transfer.validUntil.getTime(),
    seqno: transfer.seqno,
    txHash: transfer.txHash,
    txLt: transfer.txLt === null ? null : transfer.txLt.toString(),
  };
  const response = { providerRef: SENTINEL_RESPONSE, ton: o.ton(row) };
  await db.$transaction(async (tx) => {
    if (o.end === 'DELIVERED') {
      await tx.fulfillmentAttempt.update({
        where: { id: attempt.id },
        data: { status: 'CONFIRMED', response, error: o.error ?? null },
      });
      await transitionOrder(tx, {
        orderId,
        from: 'PROCESSING',
        to: 'DELIVERED',
        actor: 'system',
        ...(o.note === undefined ? {} : { note: o.note }),
      });
      return;
    }
    await tx.fulfillmentAttempt.update({
      where: { id: attempt.id },
      data: { status: 'UNKNOWN', response, error: o.error ?? null },
    });
    await transitionOrder(tx, {
      orderId,
      from: 'PROCESSING',
      to: 'NEEDS_REVIEW',
      actor: 'system',
      reason: o.reason ?? 'CONFIRM_TIMEOUT',
      ...(o.note === undefined ? {} : { note: o.note }),
    });
  });
  return { orderId, transferId: row.id, txHash: row.txHash, txLt: row.txLt };
}

/** An admin partial refund of a DELIVERED order, as S10f writes it (one transaction). */
export async function partialRefund(
  db: Db,
  input: { orderId: string; userId: string; adminId: string; amountTiyin: bigint },
): Promise<{ auditId: string; entryId: string }> {
  return db.$transaction(async (tx) => {
    const audit = await tx.auditLog.create({
      data: {
        actorType: 'ADMIN',
        actorId: input.adminId,
        action: 'ORDER_REFUND',
        targetType: 'Order',
        targetId: input.orderId,
        reason: 'e2e partial refund',
        after: { mode: 'PARTIAL', amountTiyin: input.amountTiyin.toString() },
      },
      select: { id: true },
    });
    const entry = await tx.ledgerEntry.create({
      data: {
        userId: input.userId,
        kind: 'REFUND',
        amountTiyin: input.amountTiyin,
        refType: 'ADMIN_ACTION',
        refId: audit.id,
      },
      select: { id: true },
    });
    return { auditId: audit.id, entryId: entry.id };
  });
}

/** An admin note on the order (`ORDER_NOTE`, as S10d writes it). */
export async function orderNote(db: Db, orderId: string, adminId: string, text: string) {
  return db.auditLog.create({
    data: {
      actorType: 'ADMIN',
      actorId: adminId,
      action: 'ORDER_NOTE',
      targetType: 'Order',
      targetId: orderId,
      after: { text },
    },
    select: { id: true },
  });
}
