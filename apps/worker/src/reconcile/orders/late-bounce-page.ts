import { recordedBounceOf, type Prisma } from '@repo/db';
import type { PrismaHolder } from '../../ton/ton-transfer.repository';
import {
  ROW,
  after,
  pageOf,
  type LateCursor,
  type LateItem,
  type LatePage,
} from './late-facts-pages';

// The late-facts step's last walk (S12, Q-13): BOUNCED transfers of NEEDS_REVIEW orders whose
// bounce no witness verified yet (kept apart from late-facts.repository.ts, 300-line rule). The
// `verifiedBy` filter reads the JSON after the page is taken (recordedBounceOf, the same strict
// reader the refund binding uses), so a malformed fact is never "verified" by a looser SQL path;
// the keyset cursor moves past verified rows like the SUSPECT walk does.

export interface BounceItem extends LateItem {
  /**
   * When the transfer row last changed (its BOUNCED write; the database clock): a bounce still
   * unverified BOUNCE_UNVERIFIED_ALERT_AFTER_MS later is the owner's `tonBounceUnverified`.
   */
  readonly since: Date;
}

const BOUNCE_ROW = { ...ROW, updatedAt: true } as const;

export async function unverifiedBouncePage(
  prisma: PrismaHolder,
  ours: Prisma.TonTransferWhereInput,
  cursor: LateCursor | null,
  limit: number,
): Promise<LatePage<BounceItem>> {
  const rows = await prisma.client.tonTransfer.findMany({
    where: {
      ...ours,
      status: 'BOUNCED',
      attempt: { order: { status: 'NEEDS_REVIEW' } },
      ...after(cursor),
    },
    select: BOUNCE_ROW,
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: limit,
  });
  const items = rows.flatMap((row) => {
    if (row.attempt === null) return [];
    const bounce = recordedBounceOf(row.attempt.response);
    // A fact the reader cannot read stays listed: the witness says NO_BOUNCE_FACT and, if it
    // lasts, the owner hears it (never a silent stuck refund).
    if (bounce !== null && bounce.verifiedBy !== null) return [];
    return [{ transferId: row.id, orderId: row.attempt.orderId, since: row.updatedAt }];
  });
  return pageOf(rows, limit, items);
}
