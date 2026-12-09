import { describe, expect, it } from 'vitest';
import { recordedBounceOf, witnessedBounceOf } from './bounce-witness.js';

// S12 gate (Q-13): the owner's TON_BOUNCED refund is bound to a bounce fact a witness verified.
// The reader is strict: a malformed fact, a malformed `verifiedBy`, or one that names another
// return transaction verifies nothing (fail closed).

const H = (c: string): string => c.repeat(64);
const BOUNCE = {
  txHash: H('a'),
  txLt: '1000',
  returnTxHash: H('b'),
  returnLt: '1006',
  returnedNanoTon: '995000000',
  destinationTxHash: H('c'),
};
const VERIFIED = {
  witnesses: 1,
  returnTxHash: H('b'),
  returnLt: '1006',
  checkedAt: '2026-12-08T10:00:00.000Z',
};
const responseOf = (bounce: unknown): unknown => ({ ton: { bounce } });

describe('recordedBounceOf / witnessedBounceOf', () => {
  it('reads a witnessed bounce', () => {
    const response = responseOf({ ...BOUNCE, verifiedBy: VERIFIED });
    expect(witnessedBounceOf(response)).toEqual({
      txHash: H('a'),
      txLt: '1000',
      returnTxHash: H('b'),
      returnLt: '1006',
      returnedNanoTon: '995000000',
      destinationTxHash: H('c'),
      destinationTxLt: null,
      verifiedBy: VERIFIED,
    });
  });

  it('reads the payee transaction ref when the fact has it (K4 review finding 1)', () => {
    const bounce = recordedBounceOf(responseOf({ ...BOUNCE, destinationTxLt: '1003' }));
    expect(bounce).toMatchObject({ destinationTxHash: H('c'), destinationTxLt: '1003' });
  });

  it('a bounce no witness verified is recorded, not witnessed', () => {
    expect(recordedBounceOf(responseOf(BOUNCE))?.verifiedBy).toBeNull();
    expect(witnessedBounceOf(responseOf(BOUNCE))).toBeNull();
  });

  it.each([
    ['no witness', { ...VERIFIED, witnesses: 0 }],
    ['a fractional count', { ...VERIFIED, witnesses: 1.5 }],
    ['a count as text', { ...VERIFIED, witnesses: '1' }],
    ['another return transaction', { ...VERIFIED, returnTxHash: H('d') }],
    ['another return time', { ...VERIFIED, returnLt: '1007' }],
    ['no time of the check', { witnesses: 1, returnTxHash: H('b'), returnLt: '1006' }],
    ['not an object', true],
  ])('verifiedBy with %s verifies nothing', (_name, verifiedBy) => {
    expect(witnessedBounceOf(responseOf({ ...BOUNCE, verifiedBy }))).toBeNull();
  });

  it.each([
    ['no response', null],
    ['no ton facts', {}],
    ['no bounce', { ton: {} }],
    ['an upper-case hash', responseOf({ ...BOUNCE, returnTxHash: H('B'), verifiedBy: VERIFIED })],
    ['a time as a number', responseOf({ ...BOUNCE, returnLt: 1006, verifiedBy: VERIFIED })],
    ['a negative amount', responseOf({ ...BOUNCE, returnedNanoTon: '-1', verifiedBy: VERIFIED })],
    ['a bounce as an array', { ton: { bounce: [BOUNCE] } }],
    // K4 review finding 1: a malformed payee ref is never read as an older fact (a weaker check).
    ['a payee lt as a number', responseOf({ ...BOUNCE, destinationTxLt: 1003 })],
    ['a null payee lt', responseOf({ ...BOUNCE, destinationTxLt: null })],
    [
      'a payee lt without its hash',
      responseOf({ ...BOUNCE, destinationTxHash: undefined, destinationTxLt: '1003' }),
    ],
    [
      'a payee lt with a bad hash',
      responseOf({ ...BOUNCE, destinationTxHash: 'x', destinationTxLt: '1003' }),
    ],
  ])('%s: no bounce at all', (_name, response) => {
    expect(recordedBounceOf(response)).toBeNull();
    expect(witnessedBounceOf(response)).toBeNull();
  });
});
