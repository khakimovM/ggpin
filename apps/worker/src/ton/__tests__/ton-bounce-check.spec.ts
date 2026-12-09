import { Address } from '@ton/core';
import { randomBytes } from 'node:crypto';
import {
  checkBounceReturn,
  isRecordedReturn,
  type BounceReturnEvidence,
} from '../ton-bounce-check';
import { txRef } from '../ton-tx-scan';
import {
  RETURNED_NANO,
  evidenceOf,
  payout,
  withInbound,
  withTx,
  type Bounced,
} from './ton-bounce-check.fixtures';
import { lateChain, type LateChain } from './ton-late-chain.fixtures';

// S12 gate (Q-13), K4 review finding 1: a recorded bounce is verified only when the primary
// source AND every expiry witness (at least one) list our payout, the payee's bounce of THAT
// payout and our return of the recorded amount, as one chain. Anything else proves nothing.

let chain: LateChain;
let a: Bounced;

const whyOf = (e: BounceReturnEvidence): string => {
  const check = checkBounceReturn(e);
  return check.kind === 'PROVEN' ? 'PROVEN' : check.why;
};

beforeEach(async () => {
  chain = lateChain();
  chain.gateway.destination(Address.parseRaw(chain.payee), 'BOUNCE');
  a = await payout(chain, 'order A');
});

describe('checkBounceReturn', () => {
  it('proves it from the primary source and every witness, counting the witnesses', () => {
    expect(checkBounceReturn(evidenceOf(chain, a, { witnesses: [a, a] }))).toEqual({
      kind: 'PROVEN',
      witnesses: 2,
    });
  });

  it('LEGACY_FACT: a fact without the payee transaction ref is never proven, even its own', () => {
    const at = { ...a, destination: null };
    const e = evidenceOf(chain, a, { destination: null, primary: at, witnesses: [at, at] });
    expect(whyOf(e)).toBe('LEGACY_FACT');
  });

  it('NO_WITNESS: the primary source alone proves nothing', () => {
    expect(whyOf(evidenceOf(chain, a, { witnesses: [] }))).toBe('NO_WITNESS');
  });

  it('NOT_FOUND: the primary source misses one of the three transactions, or lists another', () => {
    for (const miss of [{ ours: null }, { destination: null }, { returned: null }]) {
      expect(whyOf(evidenceOf(chain, a, { primary: { ...a, ...miss } }))).toBe('NOT_FOUND');
    }
    expect(whyOf(evidenceOf(chain, a, { primary: { ...a, returned: a.ours } }))).toBe('NOT_FOUND');
  });

  it('WITNESS_NOT_FOUND: any witness without the very transactions (mutant: witnesses not read)', () => {
    const blind = { ours: null, destination: null, returned: null };
    expect(whyOf(evidenceOf(chain, a, { witnesses: [blind] }))).toBe('WITNESS_NOT_FOUND');
    expect(whyOf(evidenceOf(chain, a, { witnesses: [a, blind] }))).toBe('WITNESS_NOT_FOUND');
    const other = { ...a, destination: a.returned };
    expect(whyOf(evidenceOf(chain, a, { witnesses: [other] }))).toBe('WITNESS_NOT_FOUND');
  });

  it('WITNESS_DISAGREES: a witness lists the same refs with another content', () => {
    const lying = { ...a, returned: withInbound(a.returned, { value: { coins: 1n } }) };
    expect(txRef(lying.returned)).toEqual(txRef(a.returned));
    expect(whyOf(evidenceOf(chain, a, { witnesses: [a, lying] }))).toBe('WITNESS_DISAGREES');
    const processed = withTx(a.destination, { description: a.ours.description });
    expect(whyOf(evidenceOf(chain, a, { witnesses: [{ ...a, destination: processed }] }))).toBe(
      'WITNESS_DISAGREES',
    );
  });

  it('NOT_A_RETURN: the primary itself lists the same refs with a content that does not hold', () => {
    const changed = { ...a, returned: withInbound(a.returned, { bounced: false }) };
    expect(whyOf(evidenceOf(chain, a, { primary: changed }))).toBe('NOT_A_RETURN');
    // Our own payout named as the return: no bounced inbound message.
    const self = { ...a, returned: a.ours };
    const e = evidenceOf(chain, a, { recorded: txRef(a.ours), primary: self, witnesses: [self] });
    expect(whyOf(e)).toBe('NOT_A_RETURN');
    expect(whyOf(evidenceOf(chain, a, { returnedNano: RETURNED_NANO + 1n }))).toBe('NOT_A_RETURN');
  });
});

describe('checkBounceReturn: two payouts of one amount to one payee (K4 review finding 1)', () => {
  it('B was delivered; a stale primary recorded the return of A for B: never proven', async () => {
    chain.gateway.destination(Address.parseRaw(chain.payee), 'PROCESS');
    const b = await payout(chain, 'order B');
    // The primary linked A's bounce and return to B's payout.
    const e = (destination: Bounced['destination'] | null) => {
      const at = { ours: b.ours, destination, returned: a.returned };
      return evidenceOf(chain, a, {
        our: txRef(b.ours),
        destination: destination === null ? null : txRef(destination),
        primary: at,
        witnesses: [at],
      });
    };
    expect(whyOf(e(a.destination))).toBe('NOT_A_RETURN');
    // B's own destination transaction processed it: no bounce to bind.
    expect(whyOf(e(b.destination))).toBe('NOT_A_RETURN');
    // An older fact (no payee transaction): never proven.
    expect(whyOf(e(null))).toBe('LEGACY_FACT');
    // A's own fact still verifies.
    expect(whyOf(evidenceOf(chain, a))).toBe('PROVEN');
  });

  it('both bounced: each return binds to its own payout only', async () => {
    const b = await payout(chain, 'order B');
    expect(whyOf(evidenceOf(chain, b))).toBe('PROVEN');
    const crossed = { ours: b.ours, destination: a.destination, returned: a.returned };
    const e = evidenceOf(chain, a, { our: txRef(b.ours), primary: crossed, witnesses: [crossed] });
    expect(whyOf(e)).toBe('NOT_A_RETURN');
  });
});

describe('older facts: the bounced body can not tell two Fragment orders apart (delta review)', () => {
  // Fragment comments of one product share their first bytes (fragment-comment-rule.ts): the
  // bounce echoes only 256 bits, so a body check would let A's return prove B. No body path exists.
  const PREMIUM = 'Telegram Premium for 3 months\n\nRef#';

  it('two Premium orders, one prefix, another Ref: neither older fact is proven', async () => {
    const fresh = lateChain();
    fresh.gateway.destination(Address.parseRaw(fresh.payee), 'BOUNCE');
    const first = await payout(fresh, `${PREMIUM}AAAAAAAAAAAAAAAAAAAAAAAA`);
    const second = await payout(fresh, `${PREMIUM}BBBBBBBBBBBBBBBBBBBBBBBB`);
    const legacy = (b: Bounced, returned: Bounced['returned']) => {
      const at = { ours: b.ours, destination: null, returned };
      return evidenceOf(fresh, b, { destination: null, primary: at, witnesses: [at] });
    };
    expect(whyOf(legacy(first, first.returned))).toBe('LEGACY_FACT');
    expect(whyOf(legacy(second, first.returned))).toBe('LEGACY_FACT');
    // With the payee transaction's ref, each binds only to its own payout.
    expect(whyOf(evidenceOf(fresh, second))).toBe('PROVEN');
    const crossed = { ours: second.ours, destination: first.destination, returned: first.returned };
    const e = evidenceOf(fresh, first, {
      our: txRef(second.ours),
      primary: crossed,
      witnesses: [crossed],
    });
    expect(whyOf(e)).toBe('NOT_A_RETURN');
  });
});

describe('isRecordedReturn: one kill-test per condition', () => {
  const base = () => evidenceOf(chain, a);

  it('holds for the real return', () => {
    expect(isRecordedReturn(a.returned, base())).toBe(true);
  });

  it('the transaction is not after our payout (tx.lt <= our lt)', () => {
    expect(isRecordedReturn(withTx(a.returned, { lt: a.ours.lt }), base())).toBe(false);
  });

  it('the bounce was created before our payout (info.createdLt)', () => {
    expect(isRecordedReturn(withInbound(a.returned, { createdLt: a.ours.lt }), base())).toBe(false);
  });

  it('another sender than the payee', () => {
    const src = new Address(0, randomBytes(32));
    expect(isRecordedReturn(withInbound(a.returned, { src }), base())).toBe(false);
  });

  it('another amount than recorded', () => {
    const value = { coins: RETURNED_NANO - 1n };
    expect(isRecordedReturn(withInbound(a.returned, { value }), base())).toBe(false);
  });

  it('not a bounced message', () => {
    expect(isRecordedReturn(withInbound(a.returned, { bounced: false }), base())).toBe(false);
  });

  it('the wrong direction: to another account, another account, or an external inbound', () => {
    const dest = new Address(0, randomBytes(32));
    expect(isRecordedReturn(withInbound(a.returned, { dest }), base())).toBe(false);
    expect(isRecordedReturn(withTx(a.returned, { address: 1n }), base())).toBe(false);
    const external = withTx(a.returned, { inMessage: a.ours.inMessage });
    expect(isRecordedReturn(external, base())).toBe(false);
  });
});
