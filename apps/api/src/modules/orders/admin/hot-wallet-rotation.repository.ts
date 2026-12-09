import { Injectable } from '@nestjs/common';
import type { Prisma } from '@repo/db';
import {
  COMPROMISE_FINDING,
  COMPROMISE_PROOF_KIND,
  TON_WALLET_AUDIT_TARGET,
  TON_WALLET_ROTATED_ACTION,
  compromiseIncidentOf,
  rotationClosedIds,
  type CompromiseIncident,
} from '@repo/shared';
import type { Db } from '../../../infra/prisma/db';
import { PrismaService } from '../../../infra/prisma/prisma.service';

// All Prisma access of `ton:wallet-rotated` (K8, packages/shared orders/wallet-rotation.ts). Reads the
// SENT_ELSEWHERE incident rows (ORDER_REVIEW_RESOLVE with that proof) and the owner's earlier
// TON_WALLET_ROTATED rows, and writes one more of the latter. AuditLog only (append-only, no
// migration). The worker reads the same rows in its signing transaction (ton-wallet-compromise.ts).

/** An incident with the wallet its transfer was signed by (null: no such transfer row). */
export interface WalletIncident extends CompromiseIncident {
  readonly walletAddress: string | null;
}

export interface CompromiseState {
  /** Incidents no rotation row lists yet, oldest first. */
  readonly open: readonly WalletIncident[];
  /** The wallets of EVERY incident's transfer, closed or not: never a "new" wallet. */
  readonly compromisedWallets: ReadonlySet<string>;
}

export interface RotationAuditInput {
  readonly newWallet: string;
  readonly before: Prisma.InputJsonObject;
  readonly after: Prisma.InputJsonObject;
  readonly reason: string;
  readonly ip: string | null;
}

@Injectable()
export class TonWalletRotationRepository {
  constructor(private readonly prisma: PrismaService) {}

  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T> {
    return this.prisma.client.$transaction(fn);
  }

  /** Two owner runs at once write one row: the second re-reads and finds nothing open. */
  async lockRotation(tx: Db): Promise<void> {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('ggpin:ton:wallet-rotated'))::text`;
  }

  /** Outside a transaction: the preview. Inside: the decision, read again under the commit. */
  async state(db: Db = this.prisma.client): Promise<CompromiseState> {
    const rows = await db.auditLog.findMany({
      where: {
        action: 'ORDER_REVIEW_RESOLVE',
        targetType: 'Order',
        AND: [
          { after: { path: ['proof', 'kind'], equals: COMPROMISE_PROOF_KIND } },
          { after: { path: ['proof', 'finding'], equals: COMPROMISE_FINDING } },
        ],
      },
      select: { id: true, targetId: true, after: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const incidents = rows
      .map(compromiseIncidentOf)
      .filter((incident): incident is CompromiseIncident => incident !== null);
    const rotations = await db.auditLog.findMany({
      where: {
        action: TON_WALLET_ROTATED_ACTION,
        targetType: TON_WALLET_AUDIT_TARGET,
        actorType: 'CLI',
      },
      select: { after: true },
    });
    const closed = new Set(rotations.flatMap((row) => rotationClosedIds(row.after)));
    const transferIds = incidents.flatMap((i) => (i.transferId === null ? [] : [i.transferId]));
    const transfers = await db.tonTransfer.findMany({
      where: { id: { in: transferIds } },
      select: { id: true, walletAddress: true },
    });
    const walletOf = new Map(transfers.map((t) => [t.id, t.walletAddress]));
    const withWallet = incidents.map((i): WalletIncident => ({
      ...i,
      walletAddress: i.transferId === null ? null : (walletOf.get(i.transferId) ?? null),
    }));
    return {
      open: withWallet.filter((i) => !closed.has(i.auditId)),
      compromisedWallets: new Set(transfers.map((t) => t.walletAddress)),
    };
  }

  /** The owner CLI's row: `actorType CLI`, no actor id, the operator in `after` (D-46). */
  createRotation(tx: Db, data: RotationAuditInput): Promise<{ id: string }> {
    return tx.auditLog.create({
      data: {
        actorType: 'CLI',
        actorId: null,
        action: TON_WALLET_ROTATED_ACTION,
        targetType: TON_WALLET_AUDIT_TARGET,
        targetId: data.newWallet,
        before: data.before,
        after: data.after,
        reason: data.reason,
        ip: data.ip,
      },
      select: { id: true },
    });
  }
}
