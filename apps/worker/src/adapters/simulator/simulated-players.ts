import {
  MAX_DIGITS_LENGTH,
  RecipientProviderRefSchema,
  recipientFieldsOf,
  type RecipientCheckResult,
} from '@repo/shared';
import { hasProviderRef, type FulfillmentRecipient } from '../fulfillment-adapter';
import type { SimScenario } from './simulator-script';

// Players of the simulated game supplier (SIM_GAMES, D-107): who exists, and which player ids make
// the supplier behave in a way a test or a person on a dry run wants to see. The table of what each
// prefix does: simulator-script.ts.

/** Player id prefixes the game simulator answers by, whatever the zone (HTTP codes, to remember). */
export const SIM_PLAYER_NOT_FOUND_PREFIX = '40400';
export const SIM_PLAYER_UNAVAILABLE_PREFIX = '50300';

/** FOUND, then the order behaves like the scenario (D-108): the dry run's way to each outcome. */
const PLAYER_SCENARIOS: readonly (readonly [string, SimScenario])[] = [
  ['40800', 'UNKNOWN'],
  ['40801', 'LOST_ANSWER'],
  ['20200', 'SLOW'],
  ['20201', 'LATE_ID'],
  ['50000', 'SUPPLIER_FAILED'],
];

const PLAYER_DIGITS = new RegExp(`^[0-9]{1,${String(MAX_DIGITS_LENGTH)}}$`);

export interface SimulatedPlayer {
  /** Text, never a number: leading zeros count and an id may exceed a safe integer. */
  readonly playerId: string;
  readonly zone: string | null;
}

/**
 * The player of an input or a stored recipient. Null for any other form (no `playerId`, not digits,
 * a field this supplier does not know): a form mismatch is our bug, never an answer about a person.
 */
export function simulatedPlayerOf(
  fields: Readonly<Record<string, string>>,
): SimulatedPlayer | null {
  const { playerId, zone, ...rest } = recipientFieldsOf(fields);
  if (playerId === undefined || !PLAYER_DIGITS.test(playerId)) return null;
  if (zone !== undefined && !PLAYER_DIGITS.test(zone)) return null;
  return Object.keys(rest).length > 0 ? null : { playerId, zone: zone ?? null };
}

/** The order's own scenario wins; with none, the player id may name one. */
export function simulatedGameScenario(
  scenario: SimScenario,
  fields: Readonly<Record<string, string>>,
): SimScenario {
  if (scenario !== 'OK') return scenario;
  const playerId = simulatedPlayerOf(fields)?.playerId ?? '';
  return PLAYER_SCENARIOS.find(([prefix]) => playerId.startsWith(prefix))?.[1] ?? 'OK';
}

/** The handle of a player: both values, so another zone is another recipient. */
export function simulatedPlayerRef({ playerId, zone }: SimulatedPlayer): string {
  return RecipientProviderRefSchema.parse(`sim_${playerId}${zone === null ? '' : `_${zone}`}`);
}

/** `validateRecipient` of the game simulator. */
export function simulatedPlayerValidation(
  scenario: SimScenario,
  input: Readonly<Record<string, string>>,
): RecipientCheckResult {
  const player = simulatedPlayerOf(input);
  if (player === null || scenario === 'UNKNOWN' || scenario === 'TIMEOUT')
    return { status: 'UNAVAILABLE' };
  if (player.playerId.startsWith(SIM_PLAYER_UNAVAILABLE_PREFIX)) return { status: 'UNAVAILABLE' };
  if (scenario === 'NOT_FOUND' || player.playerId.startsWith(SIM_PLAYER_NOT_FOUND_PREFIX)) {
    return { status: 'NOT_FOUND' };
  }
  return {
    status: 'FOUND',
    providerRef: simulatedPlayerRef(player),
    displayName: `SimPlayer_${player.playerId}`,
  };
}

/** The recipient re-check of the game simulator's `prepare`: null = still the validated player. */
export function simulatedPlayerProblem(
  scenario: SimScenario,
  recipient: FulfillmentRecipient,
): 'RECIPIENT_GONE' | 'RECIPIENT_CHANGED' | 'RECIPIENT_REFUSED' | null {
  const player = simulatedPlayerOf(recipient.fields);
  if (!hasProviderRef(recipient) || player === null || scenario === 'NOT_FOUND') {
    return 'RECIPIENT_GONE';
  }
  if (player.playerId.startsWith(SIM_PLAYER_NOT_FOUND_PREFIX)) return 'RECIPIENT_GONE';
  if (scenario === 'GOT_PREMIUM') return 'RECIPIENT_REFUSED';
  return recipient.providerRef === simulatedPlayerRef(player) ? null : 'RECIPIENT_CHANGED';
}
