import { createHash } from 'node:crypto';
import {
  MAX_DIGITS_LENGTH,
  RECIPIENT_CHECK_TIMEOUT_MS,
  RecipientProviderRefSchema,
  normalizeTgUsername,
  recipientFieldsOf,
  type FragmentProductKind,
  type RecipientCheckResult,
} from '@repo/shared';
import { hasProviderRef, type FulfillmentRecipient } from '../fulfillment-adapter';

// What the simulated providers do, per order (tests) or for every order (dev). Never a secret,
// never a network call: the simulator answers from memory.
//
// Scenario    Fragment simulator (TON-paid)             Reseller simulator (USDT)
// OK          prepare READY at the simulated price      send SENT, confirm DELIVERED
// PRICE_UP    prepare READY at twice the price          the same, twice the price
// NOT_FOUND   validate NOT_FOUND, prepare RECIPIENT_GONE the same
// NOT_SENT    prepare REFUSED (Fragment refuses)        send NOT_SENT (MANUAL proof: review)
// UNKNOWN     prepare throws (Fragment unreachable)     send UNKNOWN
// TIMEOUT     prepare throws (Fragment times out)       send SENT, confirm PENDING for ever
// GOT_PREMIUM prepare RECIPIENT_REFUSED (Premium appeared  prepare RECIPIENT_REFUSED
//             after the quote; validation still FOUND)
//
// The game simulator (SIM_GAMES, USDT) does what the reseller does, with two differences: UNKNOWN is
// "the supplier took the order, its answer was lost" and GOT_PREMIUM stands for any refusal of a
// found player (a region mismatch). It also answers by the player id:
//   40400*  NOT_FOUND (and `prepare`: RECIPIENT_GONE)
//   50300*  UNAVAILABLE (and `prepare`: a transient failure, nothing is sent)
//   40800*  FOUND, then `send` has no answer: NEEDS_REVIEW, never sent again
//   other   FOUND, providerRef `sim_<playerId>[_<zone>]`
//
// The TON side of a Fragment payout (landed, lost, bounced...) is scripted on the fake chain
// (FakeTonGateway), not here.
//
// `validateRecipient` under OK also answers by the username's shape (dev and tests, docs/06 S3b),
// always on the normalized username (normalizeTgUsername: no `@`, lower case):
//   notfound_*   NOT_FOUND (and `prepare` of such a recipient: RECIPIENT_GONE)
//   slowcheck_*  answers only after SIM_SLOW_CHECK_MS, longer than any caller waits: UNAVAILABLE
//   haspremium_* Telegram Premium only (fragmentProductKind PREMIUM): REFUSED HAS_PREMIUM, and
//                `prepare` of such a recipient RECIPIENT_REFUSED; any other product: FOUND
//   premiumext_* Telegram Premium only: FOUND with the PREMIUM_EXTENDS notice; otherwise FOUND
//   any other    FOUND, providerRef `sim_<username>`, displayName = the username

export const SIM_SCENARIOS = [
  'OK',
  'PRICE_UP',
  'NOT_FOUND',
  'NOT_SENT',
  'UNKNOWN',
  'TIMEOUT',
  'GOT_PREMIUM',
] as const;
export type SimScenario = (typeof SIM_SCENARIOS)[number];

export class SimulatorScript {
  private fallback: SimScenario = 'OK';
  private readonly byOrder = new Map<string, SimScenario>();

  /** Every order without a scenario of its own. */
  setDefault(scenario: SimScenario): void {
    this.fallback = scenario;
  }

  set(orderId: string, scenario: SimScenario): void {
    this.byOrder.set(orderId, scenario);
  }

  scenarioFor(orderId: string | null): SimScenario {
    return (orderId === null ? undefined : this.byOrder.get(orderId)) ?? this.fallback;
  }
}

/** The handle the simulators give a username (and expect back on the order). */
export function simulatedProviderRef(username: string): string {
  return RecipientProviderRefSchema.parse(`sim_${username}`);
}

/**
 * The simulated Fragment payee: a fixed workchain-0 address no key is known for (sha256 of a
 * label), so value sent to it on a real chain would be lost. Only the in-memory chain ever sees
 * it. Dev: add it to FRAGMENT_PAY_ADDRESSES to let dry-run payouts through (docs/06 "Dev va test").
 */
export const SIMULATED_FRAGMENT_PAY_ADDRESS = `0:${createHash('sha256')
  .update('simulated fragment pay address')
  .digest('hex')}`;

/** Thrown by a simulated provider that is "unreachable" (scenarios UNKNOWN and TIMEOUT). */
export class SimulatedOutageError extends Error {
  constructor(scenario: SimScenario) {
    super(`simulated provider outage (${scenario})`);
    this.name = 'SimulatedOutageError';
  }
}

/** Username prefixes the simulated `validateRecipient` answers by (scenario OK only). */
export const SIM_NOT_FOUND_PREFIX = 'notfound_';
export const SIM_SLOW_CHECK_PREFIX = 'slowcheck_';
/** Telegram Premium only (phase 6): the account already has Premium; the gift is refused. */
export const SIM_HAS_PREMIUM_PREFIX = 'haspremium_';
/** Telegram Premium only (phase 6): the account already has Premium; the gift extends it. */
export const SIM_PREMIUM_EXTENDS_PREFIX = 'premiumext_';
/** How long a `slowcheck_*` lookup takes: longer than the API ever waits for an answer. */
export const SIM_SLOW_CHECK_MS = RECIPIENT_CHECK_TIMEOUT_MS + 5_000;

const NOT_FOUND: RecipientCheckResult = { status: 'NOT_FOUND' };
const UNAVAILABLE: RecipientCheckResult = { status: 'UNAVAILABLE' };
const HAS_PREMIUM: RecipientCheckResult = { status: 'REFUSED', reason: 'HAS_PREMIUM' };

/** The raw `username` field (own key only); undefined when absent or blank. */
function rawUsernameOf(fields: Readonly<Record<string, string>>): string | undefined {
  const raw = Object.hasOwn(fields, 'username') ? fields['username'] : undefined;
  return raw === undefined || raw.trim() === '' ? undefined : raw;
}

/** The normalized username of an input or a stored recipient; null when there is none. */
function usernameOf(fields: Readonly<Record<string, string>>): string | null {
  const raw = rawUsernameOf(fields);
  return raw === undefined ? null : normalizeTgUsername(raw);
}

// The timer is unref'd: a caller that stopped waiting (the validate-recipient deadline) never
// keeps a test or a stopping worker alive for it. The caller's signal ends it at once (S7, I-1):
// an adapter settles when its caller gives up, it does not run on in the background.
function slowAnswer(signal: AbortSignal | undefined): Promise<RecipientCheckResult> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(UNAVAILABLE), SIM_SLOW_CHECK_MS);
    timer.unref();
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve(UNAVAILABLE);
      },
      { once: true },
    );
  });
}

/**
 * `validateRecipient` of both simulators.
 * - No `username` field, or a blank one: UNAVAILABLE. The question itself is malformed (a form
 *   mismatch, our bug), so no answer about a person is given: fail-closed (CR #11).
 * - A value that cannot be a Telegram username (`x`, `1abc`): NOT_FOUND, which is what the real
 *   provider answers when searching for it — there is a question, and nobody has that name.
 * - `kind`: the product's fragmentProductKind; the Premium prefixes answer only for PREMIUM.
 */
export function simulatedValidation(
  scenario: SimScenario,
  input: Readonly<Record<string, string>>,
  signal?: AbortSignal,
  kind: FragmentProductKind | null = null,
): Promise<RecipientCheckResult> {
  if (signal?.aborted === true || rawUsernameOf(input) === undefined) {
    return Promise.resolve(UNAVAILABLE);
  }
  const username = usernameOf(input);
  if (scenario === 'NOT_FOUND' || username === null) return Promise.resolve(NOT_FOUND);
  if (scenario === 'UNKNOWN' || scenario === 'TIMEOUT') return Promise.resolve(UNAVAILABLE);
  if (scenario === 'OK' && username.startsWith(SIM_NOT_FOUND_PREFIX)) {
    return Promise.resolve(NOT_FOUND);
  }
  if (scenario === 'OK' && username.startsWith(SIM_SLOW_CHECK_PREFIX)) return slowAnswer(signal);
  const premium = scenario === 'OK' && kind === 'PREMIUM';
  if (premium && username.startsWith(SIM_HAS_PREMIUM_PREFIX)) return Promise.resolve(HAS_PREMIUM);
  const found: Extract<RecipientCheckResult, { status: 'FOUND' }> = {
    status: 'FOUND',
    providerRef: simulatedProviderRef(username),
    displayName: username,
  };
  if (premium && username.startsWith(SIM_PREMIUM_EXTENDS_PREFIX)) {
    return Promise.resolve({ ...found, notices: ['PREMIUM_EXTENDS'] });
  }
  return Promise.resolve(found);
}

/**
 * The recipient re-check of `prepare`: null when it is still the validated one. Consistent with
 * `simulatedValidation`: for every normalized username it answers FOUND for, its providerRef
 * gives null here, so a dry-run order is never refunded as RECIPIENT_CHANGED. A Premium recipient
 * it REFUSES (`haspremium_*`) is RECIPIENT_REFUSED here too (phase 6).
 */
export function simulatedRecipientProblem(
  scenario: SimScenario,
  recipient: FulfillmentRecipient,
  kind: FragmentProductKind | null = null,
): 'RECIPIENT_GONE' | 'RECIPIENT_CHANGED' | 'RECIPIENT_REFUSED' | null {
  if (!hasProviderRef(recipient) || scenario === 'NOT_FOUND') return 'RECIPIENT_GONE';
  const username = usernameOf(recipient.fields);
  if (username === null) return 'RECIPIENT_GONE';
  if (scenario === 'OK' && username.startsWith(SIM_NOT_FOUND_PREFIX)) return 'RECIPIENT_GONE';
  if (scenario === 'OK' && kind === 'PREMIUM' && username.startsWith(SIM_HAS_PREMIUM_PREFIX)) {
    return 'RECIPIENT_REFUSED';
  }
  return recipient.providerRef === simulatedProviderRef(username) ? null : 'RECIPIENT_CHANGED';
}

// ---- Players of the simulated game supplier (SIM_GAMES, D-107) ----

/** Player id prefixes the game simulator answers by, whatever the zone (HTTP codes, to remember). */
export const SIM_PLAYER_NOT_FOUND_PREFIX = '40400';
export const SIM_PLAYER_UNAVAILABLE_PREFIX = '50300';
/** FOUND, but the supplier takes the order and its answer is lost: NEEDS_REVIEW. */
export const SIM_PLAYER_LOST_ANSWER_PREFIX = '40800';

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
  if (player === null || scenario === 'UNKNOWN' || scenario === 'TIMEOUT') return UNAVAILABLE;
  if (player.playerId.startsWith(SIM_PLAYER_UNAVAILABLE_PREFIX)) return UNAVAILABLE;
  if (scenario === 'NOT_FOUND' || player.playerId.startsWith(SIM_PLAYER_NOT_FOUND_PREFIX)) {
    return NOT_FOUND;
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
