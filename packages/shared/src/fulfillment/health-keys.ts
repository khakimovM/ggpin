// Redis keys through which the worker reports adapter health and the API/router reads it. One
// builder in one place: a typo would make a dead Fragment session look healthy (or the reverse).
import { z } from 'zod';
import { SUPPLIER_DOWN_CAUSES } from './supplier-alerts';
import { BUYPIN_ADAPTER } from './supplier-codes';

/**
 * Fragment session health: `ok` while the keep-alive sees a logged-in page, `down` once the
 * session is DEAD. The API readiness probe maps a missing key to `disabled` (docs/04 health),
 * so only these two values are ever written.
 */
export const FRAGMENT_HEALTH_KEY = 'fragment:health';
export const FRAGMENT_HEALTH_VALUES = ['ok', 'down'] as const;
export type FragmentHealthValue = (typeof FRAGMENT_HEALTH_VALUES)[number];

/** `FulfillmentAdapter.health()` (docs/06): what the router reads to pick a route. */
export const ADAPTER_HEALTH_VALUES = ['OK', 'DEGRADED', 'DOWN'] as const;
export type AdapterHealth = (typeof ADAPTER_HEALTH_VALUES)[number];

/** Adapter codes are `ProductRoute.adapter` values: FRAGMENT, RESELLER_STARS, FAZERCARDS... */
const AdapterCodeSchema = z.string().regex(/^[A-Z][A-Z0-9_]{0,31}$/);

/** `adapter:health:<code>`. Throws on a code that could escape the key namespace. */
export function adapterHealthKey(adapterCode: string): string {
  return `adapter:health:${AdapterCodeSchema.parse(adapterCode)}`;
}

// ---------------------------------------------------------------------------------------------
// The value under `adapter:health:<code>`: what the fulfillment worker publishes for the admin panel
// (docs/04 route `health`, `healthCheckedAt`). The worker writes it with a TTL of a few periods, so a
// worker that stopped leaves no value and the api answers UNKNOWN, never a stale OK. A status, a
// reason CODE and the supplier mode only: never a key, a balance or an amount.
//
// Text, not JSON: the api reads keys of other roles bounded to 64 bytes (bounded-read.ts), and
// `DEGRADED|LOW_BALANCE|readonly|1766050000000` is 43.

/** The adapters whose worker publishes `adapter:health:<code>`; the api reads only these keys. */
export const HEALTH_PUBLISHING_ADAPTERS = [BUYPIN_ADAPTER] as const;

/** How often the worker publishes, and how long a published value lives (three periods). */
export const ADAPTER_HEALTH_PUBLISH_EVERY_MS = 60_000;
export const ADAPTER_HEALTH_TTL_MS = 3 * ADAPTER_HEALTH_PUBLISH_EVERY_MS;

/** A supplier's own switch (BUYPIN_MODE); `off` also for a dry run, which asks nothing. */
export const ADAPTER_MODES = ['off', 'readonly', 'live'] as const;
export type AdapterMode = (typeof ADAPTER_MODES)[number];

/**
 * Why a published health is not OK: the supplier's own down causes (supplier-alerts.ts), a balance
 * under the minimum, a pause after failed purchases, no certain answer yet since boot, the mode
 * (`OFF`, `READONLY`: looks, never sells), or `live` without an adapter in the registry.
 */
export const ADAPTER_HEALTH_REASONS = [
  ...SUPPLIER_DOWN_CAUSES,
  'LOW_BALANCE',
  'PAUSED',
  'NO_ANSWER',
  'OFF',
  'READONLY',
  'NOT_ROUTED',
] as const;
export type AdapterHealthReason = (typeof ADAPTER_HEALTH_REASONS)[number];

export interface AdapterHealthRecord {
  readonly health: AdapterHealth;
  /** Null exactly when `health` is OK. */
  readonly reason: AdapterHealthReason | null;
  readonly mode: AdapterMode;
  /** When the worker judged it (epoch ms). */
  readonly checkedAtMs: number;
}

const NO_REASON = '-';
const EPOCH_MS = /^[1-9]\d{0,14}$/;

const oneOf = <T extends string>(list: readonly T[], text: string | undefined): T | undefined =>
  list.find((item) => item === text);

/** Throws on a record the reader would refuse: a writer bug must not publish a value read as junk. */
export function encodeAdapterHealth(record: AdapterHealthRecord): string {
  const { health, reason, mode, checkedAtMs } = record;
  if ((health === 'OK') !== (reason === null) || !Number.isSafeInteger(checkedAtMs)) {
    throw new Error('adapter health: OK goes without a reason, anything else with one');
  }
  return [health, reason ?? NO_REASON, mode, String(checkedAtMs)].join('|');
}

/** Null for anything the worker would not write (fail closed: the api then says UNKNOWN). */
export function decodeAdapterHealth(text: string): AdapterHealthRecord | null {
  const parts = text.split('|');
  if (parts.length !== 4) return null;
  const [rawHealth, rawReason, rawMode, rawAt] = parts;
  const health = oneOf(ADAPTER_HEALTH_VALUES, rawHealth);
  const mode = oneOf(ADAPTER_MODES, rawMode);
  const reason = rawReason === NO_REASON ? null : oneOf(ADAPTER_HEALTH_REASONS, rawReason);
  if (health === undefined || mode === undefined || reason === undefined) return null;
  if ((health === 'OK') !== (reason === null)) return null;
  if (rawAt === undefined || !EPOCH_MS.test(rawAt)) return null;
  return { health, reason, mode, checkedAtMs: Number(rawAt) };
}
