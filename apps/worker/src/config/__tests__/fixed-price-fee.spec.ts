import { FIXED_PRICE_TON_FEE_NANO } from '@repo/shared';
import { z } from 'zod';
import { workerTonShape } from '../ton-env';

// SA I-5 (D-87): the fixed-price floor assumes the TON fee of one payout is the worker's default
// fee reserve. If the default (or the production env, deploy/RELEASE.md §8) is raised, the shared
// constant must be raised with it, or the floor would sit below the real reserve.
describe('FIXED_PRICE_TON_FEE_NANO', () => {
  it('is the default TON_FEE_RESERVE_NANO', () => {
    const defaults = z.object(workerTonShape).parse({});
    expect(defaults.TON_FEE_RESERVE_NANO).toBe(FIXED_PRICE_TON_FEE_NANO);
  });
});
