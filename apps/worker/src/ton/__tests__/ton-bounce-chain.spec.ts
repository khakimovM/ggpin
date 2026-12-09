import { rawAddress } from '../ton-address';
import { randomBytes } from 'node:crypto';
import {
  Address,
  Dictionary,
  type CommonMessageInfoInternal,
  type Message,
  type TransactionDescription,
  type TransactionDescriptionGeneric,
} from '@ton/core';
import { destinationBouncedOurs, outsTo } from '../ton-bounce-chain';
import {
  RETURNED_NANO,
  payout,
  withInbound,
  withTx,
  type Bounced,
} from './ton-bounce-check.fixtures';
import { lateChain, type LateChain } from './ton-late-chain.fixtures';

// K4 delta review (SA I-1): the payee's transaction binds a bounce to OUR payout only when every
// link holds; one kill-test per condition of destinationBouncedOurs (and of bounceSentBack, which
// it uses: a generic description, aborted, bounce phase ok, the bounced message to our wallet).

let chain: LateChain;
let a: Bounced;

function input(overrides: Partial<Parameters<typeof destinationBouncedOurs>[0]> = {}) {
  const back = a.returned.inMessage;
  if (back?.info.type !== 'internal') throw new Error('no bounced inbound message');
  return {
    destination: a.destination,
    payee: Address.parseRaw(chain.payee),
    wallet: chain.wallet.address,
    outs: outsTo(a.ours, rawAddress(Address.parseRaw(chain.payee))),
    returnCreatedLt: back.info.createdLt,
    returnedNano: RETURNED_NANO,
    ...overrides,
  };
}

/** The payee transaction with the internal info of its out messages patched (same lt and hash). */
function withOut(patch: Partial<CommonMessageInfoInternal>) {
  const outMessages = Dictionary.empty<number, Message>();
  for (const [key, message] of a.destination.outMessages) {
    if (message.info.type !== 'internal') throw new Error('an internal bounce only');
    outMessages.set(key, { ...message, info: { ...message.info, ...patch } });
  }
  return withTx(a.destination, { outMessages });
}

/** The payee transaction with its generic description patched (same lt and hash). */
function withDescription(patch: Partial<TransactionDescriptionGeneric>) {
  const d = a.destination.description;
  if (d.type !== 'generic') throw new Error('the fake bounce is a generic transaction');
  const description: TransactionDescription = { ...d, ...patch };
  return withTx(a.destination, { description });
}

beforeEach(async () => {
  chain = lateChain();
  chain.gateway.destination(Address.parseRaw(chain.payee), 'BOUNCE');
  a = await payout(chain, 'order A');
});

describe('destinationBouncedOurs', () => {
  it('holds for the real payee transaction of our payout', () => {
    expect(destinationBouncedOurs(input())).toBe(true);
  });

  it('the bounced message is not the one the return received (createdLt)', () => {
    const { returnCreatedLt } = input();
    expect(destinationBouncedOurs(input({ returnCreatedLt: returnCreatedLt + 1n }))).toBe(false);
  });

  it('the bounced value is not the recorded amount', () => {
    expect(destinationBouncedOurs(input({ returnedNano: RETURNED_NANO + 1n }))).toBe(false);
  });

  it('the bounce phase is not ok', () => {
    const noFunds = withDescription({ bouncePhase: { type: 'negative-funds' } });
    expect(destinationBouncedOurs(input({ destination: noFunds }))).toBe(false);
    expect(
      destinationBouncedOurs(input({ destination: withDescription({ bouncePhase: undefined }) })),
    ).toBe(false);
  });

  it('the payee transaction was not aborted', () => {
    expect(
      destinationBouncedOurs(input({ destination: withDescription({ aborted: false }) })),
    ).toBe(false);
  });

  it('the description is not generic, though aborted with a bounce phase ok', () => {
    const d = a.destination.description;
    if (d.type !== 'generic') throw new Error('the fake bounce is a generic transaction');
    // A real @ton/core variant (merge-install has `aborted`), carrying the generic phases as
    // well: only the type check refuses it (delta review: a storage stub had no `aborted`).
    const splitInfo = {
      currentShardPrefixLength: 0,
      accountSplitDepth: 0,
      thisAddress: 0n,
      siblingAddress: 0n,
    };
    const mergeInstall: TransactionDescription = {
      ...d,
      type: 'merge-install',
      splitInfo,
      prepareTransaction: a.ours,
    };
    expect(mergeInstall).toMatchObject({ aborted: true, bouncePhase: { type: 'ok' } });
    const destination = withTx(a.destination, { description: mergeInstall });
    expect(destinationBouncedOurs(input({ destination }))).toBe(false);
  });

  it('the bounced message is not flagged bounced (bounceSentBack)', () => {
    expect(destinationBouncedOurs(input({ destination: withOut({ bounced: false }) }))).toBe(false);
  });

  it('the bounced message goes to another account than our wallet (bounceSentBack)', () => {
    const dest = new Address(0, randomBytes(32));
    expect(destinationBouncedOurs(input({ destination: withOut({ dest }) }))).toBe(false);
  });

  it('the payee transaction took a message from another sender (processedOurMessage)', () => {
    const src = new Address(0, randomBytes(32));
    const destination = withInbound(a.destination, { src });
    expect(destinationBouncedOurs(input({ destination }))).toBe(false);
  });

  it('the transaction is not the payee account s (isAccountOf)', () => {
    expect(
      destinationBouncedOurs(input({ destination: withTx(a.destination, { address: 1n }) })),
    ).toBe(false);
  });

  it('it did not take our out message (no out, or another payout s)', async () => {
    expect(destinationBouncedOurs(input({ outs: [] }))).toBe(false);
    const b = await payout(chain, 'order B');
    const other = outsTo(b.ours, rawAddress(Address.parseRaw(chain.payee)));
    expect(destinationBouncedOurs(input({ outs: other }))).toBe(false);
  });
});
