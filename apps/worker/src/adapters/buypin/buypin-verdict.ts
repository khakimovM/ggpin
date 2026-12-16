import {
  SUPPLIER_TARIFF_WARNING_MS,
  type SupplierDownCause,
  type SupplierTariff,
} from '@repo/shared';
import { BuypinError } from './buypin-http';
import type { BuypinAccount, BuypinPlan } from './buypin-parsers';

/** What one look at the account says. Any `down` or `lowBalance` means: nothing is sold. */
export interface BuypinVerdict {
  readonly down: readonly SupplierDownCause[];
  readonly lowBalance: boolean;
  readonly expiring: readonly SupplierTariff[];
}

function runs({ active, expiresAt }: BuypinPlan, nowMs: number): boolean {
  return active && (expiresAt === null || expiresAt.getTime() > nowMs);
}

/** Both plans are needed: the prices we sell from, and the name check (D-108 (5)). */
export function accountVerdict(
  account: BuypinAccount,
  minBalanceMicroUsdt: bigint | null,
  nowMs: number,
): BuypinVerdict {
  const plans = [
    ['RESELLER', account.reseller],
    ['VALIDATION', account.validation],
  ] as const;
  const soon = nowMs + SUPPLIER_TARIFF_WARNING_MS;
  return {
    down: plans.filter(([, plan]) => !runs(plan, nowMs)).map(([name]) => name),
    lowBalance: minBalanceMicroUsdt !== null && account.balanceMicroUsdt < minBalanceMicroUsdt,
    expiring: plans
      .filter(([, plan]) => runs(plan, nowMs) && !runs(plan, soon))
      .map(([name]) => name),
  };
}

/**
 * What a failed look says: a refused key and an unknown answer are certain (DOWN now); an outage, a
 * 429 or a timeout says nothing about the account (null: the last good look counts until it is old).
 */
export function failureCause(error: unknown): SupplierDownCause | null {
  if (!(error instanceof BuypinError)) return 'SHAPE';
  switch (error.code) {
    case 'AUTH':
      return 'AUTH';
    case 'SHAPE':
    case 'LIST_NOT_OURS':
    case 'REDIRECT':
    case 'TOO_LARGE':
    case 'NOT_FOUND':
    case 'REFUSED':
    case 'BAD_CALL':
      return 'SHAPE';
    case 'BUDGET':
    case 'RATE_LIMITED':
    case 'TIMEOUT':
    case 'ABORTED':
    case 'NETWORK':
    case 'SERVER':
      return null;
  }
}
