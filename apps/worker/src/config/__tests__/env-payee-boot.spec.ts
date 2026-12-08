import { randomBytes } from 'node:crypto';
import { Address } from '@ton/core';
import { FRAGMENT_RECORDED_PAYEES } from '../../adapters/fragment/fragment-payees';
import { EnvValidationError, loadEnv } from '../env';
import { liveTonProblems, type LiveTonEnv } from '../ton-env-live';
import { TEST_ENV_SOURCE } from './test-env';
import { tonLiveSource } from './ton-live-env';

// D-89 SA L-6: a live mainnet worker (FULFILLMENT_DRY_RUN=false) refuses to boot unless
// FRAGMENT_PAY_ADDRESSES lists BOTH recorded Fragment payees (Stars and Premium are paid to
// different accounts). Not read from the catalog: an admin may put a product on sale without a
// restart, and each payee is bound to its own product (D-89 SA L-3), so listing both opens nothing.
// The message names the product, never an address.

const STARS = FRAGMENT_RECORDED_PAYEES.STARS;
const PREMIUM = FRAGMENT_RECORDED_PAYEES.PREMIUM;
const OTHER = new Address(0, randomBytes(32)).toRawString();
const STARS_MISSING =
  'FRAGMENT_PAY_ADDRESSES: the recorded Fragment Telegram Stars payee is required on mainnet';
const PREMIUM_MISSING =
  'FRAGMENT_PAY_ADDRESSES: the recorded Fragment Telegram Premium payee is required on mainnet';
/** Everything a live mainnet source sets besides the list (the witness pair too, D-60 (2)). */
const SOURCE = {
  TON_MAX_PER_ORDER_NANO: '1',
  TON_MAX_DAILY_NANO: '1',
  TON_WITNESS_ENDPOINT: 'https://tonapi.io',
  TON_WITNESS_API_KEY_FILE: '/run/secrets/ton_witness_api_key',
};

function payeeProblems(list: string | undefined, network: 'mainnet' | 'testnet' = 'mainnet') {
  const env: LiveTonEnv = {
    TON_NETWORK: network,
    TON_API_ENDPOINT: 'https://toncenter.com/api/v2/jsonRPC',
    TON_API_KEY: 'marker',
    TON_WALLET_ADDRESS: OTHER,
    FRAGMENT_PAY_ADDRESSES: list,
  };
  return liveTonProblems(env, SOURCE).filter((p) => p.startsWith('FRAGMENT_PAY_ADDRESSES'));
}

describe('liveTonProblems: both recorded Fragment payees on a live mainnet worker (D-89 SA L-6)', () => {
  it('accepts both, in any order and spelling, with other allowed addresses beside them', () => {
    expect(payeeProblems(`${STARS},${PREMIUM}`)).toEqual([]);
    const raw = (text: string) => Address.parse(text).toRawString().toUpperCase();
    expect(payeeProblems(` ${raw(PREMIUM)} , ${OTHER}, ${raw(STARS)}`)).toEqual([]);
  });

  it('refuses a list without the Premium payee, or without the Stars payee', () => {
    const noPremium = payeeProblems(STARS);
    expect(noPremium).toHaveLength(1);
    expect(noPremium[0]).toContain(PREMIUM_MISSING);
    const noStars = payeeProblems(`${PREMIUM},${OTHER}`);
    expect(noStars).toHaveLength(1);
    expect(noStars[0]).toContain(STARS_MISSING);
    const neither = payeeProblems(OTHER);
    expect(neither.join('\n')).toContain(STARS_MISSING);
    expect(neither.join('\n')).toContain(PREMIUM_MISSING);
  });

  it('an empty list keeps its own refusal', () => {
    expect(payeeProblems(undefined)).toEqual([
      'FRAGMENT_PAY_ADDRESSES: at least one address is required on mainnet with FULFILLMENT_DRY_RUN=false',
    ]);
  });

  it('a live testnet worker is not bound to them (Fragment pays on mainnet only)', () => {
    expect(payeeProblems(OTHER, 'testnet')).toEqual([]);
    expect(payeeProblems(undefined, 'testnet')).toEqual([]);
  });
});

describe('worker env boot: the refusal names the product, never an address', () => {
  function problemsOf(source: Record<string, string>): string {
    try {
      loadEnv(source, () => 'witness-marker');
      return '';
    } catch (error) {
      if (error instanceof EnvValidationError) return error.message;
      throw error;
    }
  }
  const live = (list: string): Record<string, string> => ({
    ...TEST_ENV_SOURCE,
    ...tonLiveSource(),
    ...SOURCE,
    FULFILLMENT_DRY_RUN: 'false',
    TON_NETWORK: 'mainnet',
    TON_API_ENDPOINT: 'https://toncenter.com/api/v2/jsonRPC',
    FRAGMENT_PAY_ADDRESSES: list,
  });

  it('a live mainnet boot with the Stars payee only is refused for Premium', () => {
    const message = problemsOf(live(STARS));
    expect(message).toContain(PREMIUM_MISSING);
    expect(message).not.toContain(STARS_MISSING);
    for (const address of [STARS, PREMIUM, Address.parse(STARS).toRawString()]) {
      expect(message).not.toContain(address);
    }
  });

  it('with both payees no payee refusal is left', () => {
    const message = problemsOf(live(`${STARS},${PREMIUM}`));
    expect(message).not.toContain('payee is required');
    expect(message).not.toContain('at least one address');
  });

  it('a dry run never asks for them', () => {
    expect(problemsOf({ ...TEST_ENV_SOURCE, FRAGMENT_PAY_ADDRESSES: OTHER })).toBe('');
  });
});
