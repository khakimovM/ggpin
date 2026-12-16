import { UNVERIFIED_FRAGMENT_PARSER } from '../../adapters/fragment/fragment-answers';
import { FragmentAdapter } from '../../adapters/fragment/fragment.adapter';
import {
  buildLiveFragmentAdapter,
  liveSessionMaxOkAgeMs,
} from '../../adapters/fragment/fragment-live';
import type { FragmentSessionRepository } from '../../adapters/fragment/fragment-session.repository';
import type { FragmentSessionStore } from '../../adapters/fragment/fragment-session.store';
import { SimulatorScript } from '../../adapters/simulator/simulator-script';
import { TEST_KEY } from '../../adapters/buypin/__tests__/buypin-fakes';
import { BuypinApiKey } from '../../config/buypin-env';
import { FRAGMENT_UP } from '../../adapters/simulator/__tests__/fragment-health-up';
import { FragmentRateLimiter } from '../../adapters/fragment/fragment-rate-limit';
import type { FulfillmentAdapter } from '../../adapters/fulfillment-adapter';
import { stubAdapter } from '../../recipients/__tests__/recipient-test-doubles';
import type { WorkerConfig } from '../../config/config.module';
import { buildTestEnv } from '../../config/__tests__/test-env';
import { buildAdapterRegistry } from '../adapter-registry';

// Which adapters a process holds (plan §8, phase 5 S8): the real FRAGMENT adapter exists only in a
// live worker, built by the factory the registry calls on that branch alone; it is DOWN without
// asking anything while its parse layer is unverified or its configuration cannot pay (stage 2).

const LIVE = { ...buildTestEnv(), FULFILLMENT_DRY_RUN: false, TON_NETWORK: 'mainnet' as const };
const LIVE_TESTNET = { ...LIVE, TON_NETWORK: 'testnet' as const };
/** A synthetic hot wallet (raw) and the live env whose link minimum fits Fragment's ~120 s. */
const HOT = `0:${'ab'.repeat(32)}`;
const FITS = { ...LIVE, TON_WALLET_ADDRESS: HOT, TON_SEND_VALID_SEC: 30 };

function liveDeps() {
  const fetch = jest.fn(() => Promise.reject(new Error('no network in tests')));
  const active = jest.fn();
  const sessions = { active } as unknown as FragmentSessionRepository;
  const store = { open: jest.fn(), save: jest.fn() } as unknown as FragmentSessionStore;
  const health = { liveAdapterHealth: jest.fn(() => Promise.resolve('OK' as const)) };
  const limiter = new FragmentRateLimiter();
  const alerts = {
    adapterDown: jest.fn(() => Promise.resolve()),
    confirmFailed: jest.fn(() => Promise.resolve()),
  };
  return { fetch, sessions, active, store, health, limiter, alerts };
}

describe('buildAdapterRegistry', () => {
  it('a non-production dry run: the simulators; the live factory is never called', () => {
    const live = jest.fn();
    const registry = buildAdapterRegistry(buildTestEnv(), new SimulatorScript(), FRAGMENT_UP, live);
    expect([...registry.keys()].sort()).toEqual(['FRAGMENT', 'RESELLER_STARS', 'SIM_GAMES']);
    expect(registry.get('FRAGMENT')).not.toBeInstanceOf(FragmentAdapter);
    expect(live).not.toHaveBeenCalled();
  });

  it('a production dry run: nothing at all', () => {
    const live = jest.fn();
    const prodDry = { ...buildTestEnv(), NODE_ENV: 'production' as const };
    expect(buildAdapterRegistry(prodDry, new SimulatorScript(), FRAGMENT_UP, live).size).toBe(0);
    expect(live).not.toHaveBeenCalled();
  });

  it('a live testnet worker: nothing at all, the live factory is never called (CR #2 / SA L-5)', () => {
    const live = jest.fn();
    const registry = buildAdapterRegistry(LIVE_TESTNET, new SimulatorScript(), FRAGMENT_UP, live);
    expect(registry.size).toBe(0);
    expect(live).not.toHaveBeenCalled();
  });

  it('a live mainnet worker: only the real FRAGMENT adapter, built once', () => {
    const deps = liveDeps();
    const live = jest.fn(() => buildLiveFragmentAdapter(LIVE, deps));
    const registry = buildAdapterRegistry(LIVE, new SimulatorScript(), FRAGMENT_UP, live);
    expect([...registry.keys()]).toEqual(['FRAGMENT']);
    expect(registry.get('FRAGMENT')).toBeInstanceOf(FragmentAdapter);
    expect(live).toHaveBeenCalledTimes(1);
  });

  describe('BUYPIN (games, D-108)', () => {
    const buypin = stubAdapter('BUYPIN', { costCurrency: 'USDT' });
    const settings = {
      key: new BuypinApiKey(TEST_KEY),
      costSurchargeBps: 200,
      minBalanceMicroUsdt: 1n,
    };
    const codes = (config: WorkerConfig, payout: FulfillmentAdapter | null = buypin) => [
      ...buildAdapterRegistry(
        config,
        new SimulatorScript(),
        FRAGMENT_UP,
        () => buildLiveFragmentAdapter(LIVE, liveDeps()),
        payout,
      ).keys(),
    ];

    it('only in a live mainnet worker with BUYPIN_MODE=live, beside FRAGMENT', () => {
      const live: WorkerConfig = { ...LIVE, BUYPIN: { mode: 'live', ...settings } };
      expect(codes(live)).toEqual(['FRAGMENT', 'BUYPIN']);
      expect(codes(live, null)).toEqual(['FRAGMENT']);
    });

    it('never with readonly, without a setting, on testnet or in a dry run', () => {
      expect(codes({ ...LIVE, BUYPIN: { mode: 'readonly', ...settings } })).toEqual(['FRAGMENT']);
      expect(codes(LIVE)).toEqual(['FRAGMENT']);
      const on = { mode: 'live' as const, ...settings };
      expect(codes({ ...LIVE_TESTNET, BUYPIN: on })).toEqual([]);
      expect(codes({ ...buildTestEnv(), BUYPIN: on })).not.toContain('BUYPIN');
    });
  });

  it('with the default TON_SEND_VALID_SEC (60 s) the real adapter is DOWN and the owner hears CONFIG', async () => {
    const deps = liveDeps();
    const adapter = buildLiveFragmentAdapter({ ...LIVE, TON_WALLET_ADDRESS: HOT }, deps);
    await expect(adapter.health()).resolves.toBe('DOWN');
    const product = { id: 'cmprodstars00000000000001', slug: 'telegram-stars' };
    await expect(
      adapter.validateRecipient(product, { username: 'u_name' }, new AbortController().signal),
    ).resolves.toEqual({ status: 'UNAVAILABLE' });
    expect(deps.alerts.adapterDown).toHaveBeenCalledWith('CONFIG');
    expect(deps.health.liveAdapterHealth).not.toHaveBeenCalled();
    expect(deps.active).not.toHaveBeenCalled();
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('an unverified parse layer keeps it DOWN: no session read, no request', async () => {
    const deps = liveDeps();
    const adapter = buildLiveFragmentAdapter(FITS, { ...deps, parser: UNVERIFIED_FRAGMENT_PARSER });
    await expect(adapter.health()).resolves.toBe('DOWN');
    expect(deps.health.liveAdapterHealth).not.toHaveBeenCalled();
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('stage 2: TON_SEND_VALID_SEC 30 and our wallet: the recorded parser, health = session', async () => {
    const deps = liveDeps();
    const adapter = buildLiveFragmentAdapter(FITS, deps);
    await expect(adapter.health()).resolves.toBe('OK');
    expect(deps.alerts.adapterDown).not.toHaveBeenCalled();
    // Premium is verified too (recorded 2026-12-07): its check asks for the session; with no
    // ACTIVE session it is UNAVAILABLE and nothing reaches the network.
    const premium = { id: 'cmprodprem000000000000001', slug: 'telegram-premium' };
    await expect(
      adapter.validateRecipient(premium, { username: 'u_name' }, new AbortController().signal),
    ).resolves.toEqual({ status: 'UNAVAILABLE' });
    expect(deps.active).toHaveBeenCalled();
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it('the session may be used while the last keep-alive OK is within three periods', () => {
    expect(liveSessionMaxOkAgeMs({ FRAGMENT_KEEPALIVE_EVERY_MS: 1_200_000 })).toBe(3_600_000);
  });
});
