import type { AdapterHealth, AdapterHealthReason, AdapterMode } from '@repo/shared';
import type { BuypinStatus } from '../buypin/buypin-health';

export interface BuypinPublicationInput {
  /** BUYPIN_MODE as the worker runs it: `off` also for a dry run (no config, no request). */
  readonly mode: AdapterMode;
  /** Whether the adapter registry holds BUYPIN, i.e. the router could send it an order. */
  readonly routed: boolean;
  /** The account watch (BuypinHealth.status). */
  readonly watch: BuypinStatus;
}

export interface BuypinPublication {
  readonly health: AdapterHealth;
  readonly reason: AdapterHealthReason | null;
}

/**
 * What the admin panel is told about BuyPin (`adapter:health:BUYPIN`). OK only when an order could be
 * sold right now: `live`, in the registry, and the watch OK. `readonly` looks at the account but
 * sells nothing, so even with a good account it is DEGRADED; a watch that is DOWN wins over it.
 */
export function buypinPublication({
  mode,
  routed,
  watch,
}: BuypinPublicationInput): BuypinPublication {
  if (mode === 'off') return { health: 'DOWN', reason: 'OFF' };
  if (mode === 'live' && !routed) return { health: 'DOWN', reason: 'NOT_ROUTED' };
  if (watch.health !== 'OK') return { health: 'DOWN', reason: watch.reason ?? 'NO_ANSWER' };
  if (mode === 'readonly') return { health: 'DEGRADED', reason: 'READONLY' };
  return { health: 'OK', reason: null };
}
