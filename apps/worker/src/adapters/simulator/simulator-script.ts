import { createHash } from 'node:crypto';
import {
  RECIPIENT_CHECK_TIMEOUT_MS,
  RecipientProviderRefSchema,
  normalizeTgUsername,
  type FragmentProductKind,
  type RecipientCheckResult,
} from '@repo/shared';
import { hasProviderRef, type FulfillmentRecipient } from '../fulfillment-adapter';
import { SimulatedOrderBook } from './simulated-order-book';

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
// The game simulator (SIM_GAMES, USDT) is a supplier without an idempotency key (D-108): every
// `send` it takes is a NEW order with an id of its own in its list (simulated-order-book.ts), so a
// core that sent twice would top up twice. GOT_PREMIUM stands for any refusal of a found player. Its
// own scenarios (the others do not know them), also by the player id of a scenario OK order:
//   UNKNOWN          40800*  the answer to `send` is lost and the order never shows in the list
//   LOST_ANSWER      40801*  the answer is lost; the list has the order
//   SLOW             20200*  named at once, done only after a while
//   LATE_ID          20201*  taken without an id; the order shows in the list after a while
//   SUPPLIER_FAILED  50000*  named, then finally `failed`: the customer is refunded
// And before anything is sent:
//   40400*  NOT_FOUND (and `prepare`: RECIPIENT_GONE)
//   50300*  UNAVAILABLE (and `prepare`: a transient failure, nothing is sent)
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
  'LOST_ANSWER',
  'SLOW',
  'LATE_ID',
  'SUPPLIER_FAILED',
] as const;
export type SimScenario = (typeof SIM_SCENARIOS)[number];

export class SimulatorScript {
  private fallback: SimScenario = 'OK';
  private readonly byOrder = new Map<string, SimScenario>();
  /** The simulated game supplier's side: it lives on when a test restarts the worker. */
  readonly gameOrders = new SimulatedOrderBook();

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
