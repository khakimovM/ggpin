import {
  ADMIN_ORDER_TEXT_LIMITS as LIMITS,
  LEDGER_REF_TYPES,
  type AdminNote,
  type AdminOrderDetailResponse,
  type LedgerRefType,
} from '@repo/shared';
import { iso, isoOrNull, type AdminReadView } from '../read/admin-read-view';
import { attemptFacts, hasWitnessConflict, lateFactOf } from './admin-attempt-facts';
import { toAdminOrderRow } from './admin-order-row.mapper';
import { shownText, shownTextOrNull } from './admin-order-text';
import type {
  AdminOrderDetailSource,
  AdminOrderLedgerSource,
} from './admin-orders-read.repository';

// `GET /admin/orders/:id` (docs/04 «Tafsilot»): the row, then the order's history as the database
// holds it, every field named. Money and minor units as strings; no formatting here.

type Detail = AdminOrderDetailResponse;
type Attempt = AdminOrderDetailSource['attempts'][number];
type Transfer = NonNullable<Attempt['tonTransfer']>;

const EXPLORERS: Readonly<Record<Detail['tonTransfers'][number]['network'], string>> = {
  mainnet: 'https://tonviewer.com/transaction/',
  testnet: 'https://testnet.tonviewer.com/transaction/',
};

/** The transfer's network as the response names it; another value is a broken CHECK. */
function networkOf(transfer: Transfer): Detail['tonTransfers'][number]['network'] {
  if (transfer.network === 'mainnet' || transfer.network === 'testnet') return transfer.network;
  throw new Error(`ton transfer ${transfer.id} has an unknown network`);
}

/** The explorer link of the transfer's own transaction, on ITS network; null without one. */
export function explorerUrlOf(
  network: 'mainnet' | 'testnet',
  txHash: string | null,
): string | null {
  return txHash === null ? null : `${EXPLORERS[network]}${encodeURIComponent(txHash)}`;
}

/** `amounts` is the reader's `orders.cost`: without it no TON amount is shown (SA #1). */
function toTransfer(
  attempt: Attempt,
  transfer: Transfer,
  amounts: boolean,
): Detail['tonTransfers'][number] {
  const network = networkOf(transfer);
  return {
    id: transfer.id,
    attemptId: attempt.id,
    status: transfer.status,
    network,
    walletAddress: transfer.walletAddress,
    toAddress: transfer.toAddress,
    amountNanoTon: amounts ? transfer.amountNanoTon.toString() : null,
    feeNanoTon: !amounts || transfer.feeNanoTon === null ? null : transfer.feeNanoTon.toString(),
    seqno: transfer.seqno,
    validUntil: iso(transfer.validUntil),
    extMsgHash: transfer.extMsgHash,
    txHash: transfer.txHash,
    txLt: transfer.txLt === null ? null : transfer.txLt.toString(),
    explorerUrl: explorerUrlOf(network, transfer.txHash),
    confirmedAt: isoOrNull(transfer.confirmedAt),
    createdAt: iso(transfer.createdAt),
    // Read from the attempt the transfer pays for: the TON module records both facts there.
    witnessConflict: hasWitnessConflict(attempt.response),
    lateFact: lateFactOf(attempt.response),
  };
}

function toAttempt(attempt: Attempt, amounts: boolean): Detail['attempts'][number] {
  return {
    id: attempt.id,
    attemptNo: attempt.attemptNo,
    adapter: attempt.adapter,
    status: attempt.status,
    externalRef: shownTextOrNull(attempt.externalRef, LIMITS.externalRef),
    error: shownTextOrNull(attempt.error, LIMITS.error),
    facts: attemptFacts(attempt.response, attempt.tonTransfer, amounts),
    createdAt: iso(attempt.createdAt),
  };
}

const isRefType = (value: string): value is LedgerRefType =>
  (LEDGER_REF_TYPES as readonly string[]).includes(value);

function toLedger(entry: AdminOrderLedgerSource): Detail['ledger'][number] {
  // refType is a CHECKed column: another value is a broken invariant, not something to show.
  if (!isRefType(entry.refType)) throw new Error(`ledger entry ${entry.id} has an unknown refType`);
  return {
    id: entry.id,
    kind: entry.kind,
    amountTiyin: entry.amountTiyin.toString(),
    refType: entry.refType,
    createdAt: iso(entry.createdAt),
  };
}

export interface AdminOrderDetailExtras {
  readonly ledger: readonly AdminOrderLedgerSource[];
  readonly refundedTiyin: bigint;
  readonly notes: readonly AdminNote[];
}

export function toAdminOrderDetail(
  order: AdminOrderDetailSource,
  extras: AdminOrderDetailExtras,
  view: AdminReadView,
): Detail {
  // Oldest first on the page (the source is newest first, for the row's `adapter`).
  const attempts = [...order.attempts].reverse();
  return {
    ...toAdminOrderRow(order, view),
    events: order.events.map((event) => ({
      from: event.from,
      to: event.to,
      actor: shownText(event.actor, LIMITS.actor),
      note: shownTextOrNull(event.note, LIMITS.note),
      createdAt: iso(event.createdAt),
    })),
    attempts: attempts.map((attempt) => toAttempt(attempt, view.orderCost)),
    tonTransfers: attempts.flatMap((attempt) =>
      attempt.tonTransfer === null
        ? []
        : [toTransfer(attempt, attempt.tonTransfer, view.orderCost)],
    ),
    ledger: extras.ledger.map(toLedger),
    refundedTiyin: extras.refundedTiyin.toString(),
    quote: {
      id: order.quote.id,
      priceTiyin: order.quote.priceTiyin.toString(),
      // D-78 (10): SUPPORT never sees what the order cost us.
      costMinor: view.orderCost ? order.quote.costMinor.toString() : null,
      maxCostMinor: view.orderCost ? order.quote.maxCostMinor.toString() : null,
      costCurrency: order.quote.costCurrency,
      createdAt: iso(order.quote.createdAt),
      expiresAt: iso(order.quote.expiresAt),
    },
    fxRate: {
      id: order.fxRate.id,
      pair: order.fxRate.pair,
      // SA #1: the rate and the TON amounts together give the cost; SUPPORT sees neither.
      rate: view.orderCost ? order.fxRate.rate : null,
      source: order.fxRate.source,
      createdAt: iso(order.fxRate.createdAt),
    },
    notes: [...extras.notes],
  };
}
