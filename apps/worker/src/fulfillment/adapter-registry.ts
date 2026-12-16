import type { AdapterHealth } from '@repo/shared';
import type { FulfillmentAdapter } from '../adapters/fulfillment-adapter';
import { SimulatedFragmentAdapter } from '../adapters/simulator/simulated-fragment.adapter';
import { SimulatedGamesAdapter } from '../adapters/simulator/simulated-games.adapter';
import { SimulatedResellerAdapter } from '../adapters/simulator/simulated-reseller.adapter';
import type { SimulatorScript } from '../adapters/simulator/simulator-script';
import type { WorkerConfig } from '../config/config.module';
import type { AdapterRegistry } from './fulfill-tokens';

/** The simulators' scenario script (one per process; tests script it per order). */
export const SIMULATOR_SCRIPT = Symbol('SIMULATOR_SCRIPT');

// Which adapters exist is decided here and only here (plan §8):
//
// | FULFILLMENT_DRY_RUN | NODE_ENV   | adapters                                             |
// | true                | dev / test | simulators: FRAGMENT, RESELLER_STARS, SIM_GAMES      |
// | true                | production | none: every order is HELD (NO_ADAPTER), nothing runs |
// | false (TON mainnet) | any        | the REAL FRAGMENT adapter (S8), built by `live`,     |
// |                     |            | and BUYPIN with BUYPIN_MODE=live (D-108)             |
// | false (TON testnet) | any        | none: Fragment sells only for mainnet TON (CR #2)    |
//
// The simulators' own constructors refuse production and DRY_RUN=false as a second line. The
// FRAGMENT simulator's health follows the Fragment session (S7, criterion 5): DOWN once the
// keep-alive declared the session DEAD, so the router sends Stars to the backup route.
// The real adapter (S8) is built only on the live branch, so a dry-run process holds no function
// that could reach fragment.com, and only for a mainnet wallet: Fragment is paid in mainnet TON, so
// a testnet worker (SA L-5) would sign testnet transfers to a mainnet payee; it gets no adapter at
// all and every order is HELD (NO_ADAPTER). Until its parse layer is built from the owner's fixtures it is
// DOWN (fragment-answers.ts, UNVERIFIED_FRAGMENT_PARSER): orders are HELD (NO_ADAPTER) and checks
// answer UNAVAILABLE, exactly as with the empty live registry before S8. No real reseller yet.
// BUYPIN (games) exists only with BUYPIN_MODE=live; `readonly` looks at the account and sells nothing.

/** Where the FRAGMENT adapter's health comes from (FragmentHealth). */
export interface FragmentHealthSource {
  simulatedAdapterHealth(): Promise<AdapterHealth>;
}

/** Builds the real FRAGMENT adapter (fragment-live.ts); called only on the live branch. */
export type LiveFragmentFactory = () => FulfillmentAdapter;

export function buildAdapterRegistry(
  config: WorkerConfig,
  script: SimulatorScript,
  fragmentHealth: FragmentHealthSource,
  live: LiveFragmentFactory | null = null,
  /** The BuyPin payout (buypin.module.ts): null unless BUYPIN_MODE=live; checked again here. */
  buypin: FulfillmentAdapter | null = null,
): AdapterRegistry {
  if (!config.FULFILLMENT_DRY_RUN) {
    if (live === null || config.TON_NETWORK !== 'mainnet') return new Map();
    const fragment = live();
    const adapters = new Map([[fragment.code, fragment]]);
    if (buypin !== null && config.BUYPIN?.mode === 'live') adapters.set(buypin.code, buypin);
    return adapters;
  }
  if (config.NODE_ENV === 'production') return new Map();
  const adapters: FulfillmentAdapter[] = [
    new SimulatedFragmentAdapter(config, script, () => fragmentHealth.simulatedAdapterHealth()),
    new SimulatedResellerAdapter(config, script),
    new SimulatedGamesAdapter(config, script),
  ];
  return new Map(adapters.map((adapter) => [adapter.code, adapter]));
}
