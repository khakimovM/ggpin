import { AdminFxPairSchema, type AdminFxRate } from '@repo/shared';
import type { FxRow } from '../../fx-admin/fx-admin.repository';
import { iso } from '../read/admin-read-view';

/** A stored rate as the panel shows it; null for a pair the panel does not know. */
export function fxRateView(row: FxRow): AdminFxRate | null {
  const pair = AdminFxPairSchema.safeParse(row.pair);
  if (!pair.success) return null;
  const { id, rate, source, createdAt } = row;
  return { id, pair: pair.data, rate, source, createdAt: iso(createdAt) };
}
