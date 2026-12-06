import { beginCell } from '@ton/core';
import { FragmentUnavailableError } from '../../adapters/fragment/fragment-api-client';
import { AdapterTransientError } from '../../adapters/fulfillment-adapter';
import { TON_PAYLOAD_HASH_KEY } from '../../ton/ton-duplicate-payload';
import {
  attemptRequestOf,
  judgePrepared,
  prepareFailureHold,
  refusedHold,
  tonInstructionOf,
  tonPayloadHashOf,
} from '../fulfill-steps';

// The core's S8 round 2 rules in fulfill-steps.ts: a Fragment instruction needs its link deadline,
// a transient prepare failure on the last try is NO_ADAPTER by class, a refusal carries its code,
// and the attempt request carries the payload hash the duplicate check reads.

const PAYLOAD = beginCell().storeUint(0, 32).storeStringTail('one link').endCell();
const BOC = PAYLOAD.toBoc().toString('base64');
const PAYEE = `0:${'ab'.repeat(32)}`;
const ORDER = { costCurrency: 'TON', costMinor: 1_000n, maxCostMinor: 1_100n } as const;
const LIMITS = { supplierMaxPerOrderMicroUsdt: 0n, payAddresses: new Set([PAYEE]) };

function prepared(adapter: string, link: number | null) {
  const ton = { toAddress: PAYEE, amountNano: '1000', payloadBoc: BOC };
  return {
    adapter,
    costCurrency: 'TON' as const,
    costMinor: 1_000n,
    request: { ton: link === null ? ton : { ...ton, linkValidUntilSec: link } },
    externalRef: null,
  };
}

describe('the link deadline in the TON instruction (CR #1 / SA H-1)', () => {
  it('FRAGMENT without it is held before SENDING; with it, sent; another payee needs none', () => {
    expect(judgePrepared(ORDER, prepared('FRAGMENT', null), LIMITS)).toEqual(
      expect.objectContaining({ kind: 'HOLD', reason: 'ADAPTER_ERROR' }),
    );
    expect(judgePrepared(ORDER, prepared('FRAGMENT', 2_000_000_000), LIMITS)).toEqual({
      kind: 'SEND',
    });
    expect(judgePrepared(ORDER, prepared('OTHER_TON', null), LIMITS)).toEqual({ kind: 'SEND' });
  });

  it.each([0, -1, 1.5, 4_102_444_801])('a deadline of %d is no instruction at all', (link) => {
    expect(tonInstructionOf(prepared('FRAGMENT', link).request)).toBeNull();
  });
});

describe('prepareFailureHold / refusedHold (CR #10 / SA L-4, CR #14)', () => {
  it('transient by class: NO_ADAPTER; anything else, even with the same words: ADAPTER_ERROR', () => {
    expect(prepareFailureHold(new FragmentUnavailableError('BUSY'))).toMatchObject({
      reason: 'NO_ADAPTER',
    });
    expect(prepareFailureHold(new AdapterTransientError('x'))).toMatchObject({
      reason: 'NO_ADAPTER',
    });
    expect(prepareFailureHold(new Error('fragment.com could not be asked: BUSY'))).toMatchObject({
      reason: 'ADAPTER_ERROR',
    });
    expect(prepareFailureHold('BUSY')).toMatchObject({ reason: 'ADAPTER_ERROR' });
  });

  it('a refusal holds ADAPTER_ERROR with PROVIDER_REFUSED_<code>', () => {
    expect(refusedHold({ status: 'REFUSED', reason: 'r', code: 'KYC' })).toEqual({
      kind: 'HOLD',
      reason: 'ADAPTER_ERROR',
      why: 'PROVIDER_REFUSED_KYC',
    });
    expect(refusedHold({ status: 'REFUSED', reason: 'r' })).toMatchObject({
      why: 'PROVIDER_REFUSED_UNSPECIFIED',
    });
  });
});

describe('the payload hash on the attempt request (SA M-2)', () => {
  it('tonPayloadHashOf: the cell hash of a valid instruction, else null', () => {
    expect(tonPayloadHashOf(prepared('FRAGMENT', 2_000_000_000).request)).toBe(
      PAYLOAD.hash().toString('hex'),
    );
    expect(tonPayloadHashOf({})).toBeNull();
    expect(tonPayloadHashOf(null)).toBeNull();
  });

  it('attemptRequestOf adds the non-null extras, refuses a non-object that must carry one', () => {
    const request = { ton: { a: 1 } };
    expect(attemptRequestOf(request, { [TON_PAYLOAD_HASH_KEY]: 'ab', other: null })).toEqual({
      ton: { a: 1 },
      tonPayloadHash: 'ab',
    });
    expect(attemptRequestOf(request, { [TON_PAYLOAD_HASH_KEY]: null })).toBe(request);
    expect(attemptRequestOf([1], { [TON_PAYLOAD_HASH_KEY]: 'ab' })).toBeNull();
    expect(attemptRequestOf('x', { [TON_PAYLOAD_HASH_KEY]: null })).toBe('x');
  });
});
