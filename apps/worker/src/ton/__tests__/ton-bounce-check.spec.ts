import { Address, type Transaction } from '@ton/core';
import { FAKE_BOUNCE_COST_NANO } from '../fake-ton.gateway';
import { checkBounceReturn, type BounceReturnEvidence } from '../ton-bounce-check';
import { txRef } from '../ton-tx-scan';
import { ONE_TON, lateChain, type LateChain } from './ton-late-chain.fixtures';

// S12 gate (Q-13): a recorded bounce is verified only when the primary source AND every expiry
// witness (at least one) list, at the recorded (lt, hash), our wallet's receipt of the payee's
// bounced message of the recorded amount, created after our payout. Anything else proves nothing.

let chain: LateChain;
let ours: Transaction;
let returned: Transaction;

function evidence(overrides: Partial<BounceReturnEvidence> = {}): BounceReturnEvidence {
  return {
    wallet: chain.wallet.address,
    payee: chain.payee,
    ourTxLt: ours.lt,
    recorded: txRef(returned),
    returnedNano: ONE_TON - FAKE_BOUNCE_COST_NANO,
    primary: returned,
    witnesses: [returned],
    ...overrides,
  };
}

const whyOf = (e: BounceReturnEvidence): string => {
  const check = checkBounceReturn(e);
  return check.kind === 'PROVEN' ? 'PROVEN' : check.why;
};

beforeEach(async () => {
  chain = lateChain();
  chain.gateway.destination(Address.parseRaw(chain.payee), 'BOUNCE');
  await chain.pay();
  const mine = chain.gateway.transactionsOf(chain.wallet.address);
  const [payout, back] = mine.slice(-2);
  if (payout === undefined || back === undefined) throw new Error('the bounce did not come back');
  ours = payout;
  returned = back;
});

describe('checkBounceReturn', () => {
  it('proves it from the primary source and every witness, counting the witnesses', () => {
    expect(checkBounceReturn(evidence({ witnesses: [returned, returned] }))).toEqual({
      kind: 'PROVEN',
      witnesses: 2,
    });
  });

  it('NO_WITNESS: the primary source alone proves nothing', () => {
    expect(whyOf(evidence({ witnesses: [] }))).toBe('NO_WITNESS');
  });

  it('NOT_FOUND: the primary source lists nothing, or another transaction, there', () => {
    expect(whyOf(evidence({ primary: null }))).toBe('NOT_FOUND');
    expect(whyOf(evidence({ primary: ours }))).toBe('NOT_FOUND');
  });

  it('WITNESS_NOT_FOUND: any witness without the very transaction (mutant: witnesses not read)', () => {
    expect(whyOf(evidence({ witnesses: [null] }))).toBe('WITNESS_NOT_FOUND');
    expect(whyOf(evidence({ witnesses: [returned, null] }))).toBe('WITNESS_NOT_FOUND');
    expect(whyOf(evidence({ witnesses: [ours] }))).toBe('WITNESS_NOT_FOUND');
  });

  it('NOT_A_RETURN: the listed transaction is not the recorded bounce', () => {
    // Our own payout transaction named as the return: no bounced inbound message.
    expect(whyOf(evidence({ recorded: txRef(ours), primary: ours, witnesses: [ours] }))).toBe(
      'NOT_A_RETURN',
    );
    // Another amount than recorded, another payee, or a bounce from before our payout.
    expect(whyOf(evidence({ returnedNano: ONE_TON }))).toBe('NOT_A_RETURN');
    expect(whyOf(evidence({ payee: chain.wallet.rawAddress }))).toBe('NOT_A_RETURN');
    expect(whyOf(evidence({ ourTxLt: returned.lt }))).toBe('NOT_A_RETURN');
  });

  it('NOT_A_RETURN: another account than our hot wallet', () => {
    const other = lateChain();
    expect(whyOf(evidence({ wallet: other.wallet.address }))).toBe('NOT_A_RETURN');
  });
});
