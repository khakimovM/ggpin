import { parseMajor } from '@repo/shared';
import type { TonWalletLock } from '../ton-lock';
import { LINK_EXPIRY_RESERVE_SEC, TON_WALLET_LOCK } from '../ton-tokens';
import type { StoreRequest } from '../ton-transfer.repository';
import { E2E_PAY_ADDRESSES, payRequest, payee, rowsOf } from './ton-e2e.fixtures';
import { pinChain, useTonE2e } from './ton-e2e.harness';

// S8 round 2 (CR #1 / SA H-1): the payee's own deadline (Fragment's link) is checked inside the
// signing transaction, under the row locks, right before `sign()`: a message whose valid_until +
// the reserve (+ the database's lag behind the chain) passes the deadline is never signed. A job
// that waited (WALLET_BUSY backoff) therefore never signs a dead link; NOT_SENT LINK_EXPIRED,
// nothing written, nothing broadcast.

const t = useTonE2e();
const TON = (major: string): bigint => parseMajor('TON', major);
const nowSec = (): number => Math.floor(Date.now() / 1_000);

describe('TON sender: never sign after the payee deadline (S8 round 2)', () => {
  it('boundary: valid_until + reserve == deadline still signs, one second less does not', async () => {
    const fixture = await t.order();
    // The chain 5 s ahead of the database: the lag is negative and counts as 0, so the rule is
    // exactly valid_until + LINK_EXPIRY_RESERVE_SEC <= deadline (a `<` mutant fails the first case).
    const chainTimeSec = nowSec() + 5;
    const validUntilSec = chainTimeSec + 60;
    let signed = 0;
    const request = (linkValidUntilSec: number): StoreRequest => ({
      order: {
        ...fixture,
        allowedTo: E2E_PAY_ADDRESSES,
        linkValidUntilSec,
        // The hash of the body this attempt would sign (delta CR #1), no other order's (S8 delta).
        payloadHash: payRequest(fixture).payload.hash().toString('hex'),
      },
      network: 'testnet',
      walletAddress: t.wallet.rawAddress,
      toAddress: payee(),
      amountNano: TON('1'),
      seqno: 0,
      validUntilSec,
      limits: { perOrderMaxNano: TON('50'), dailyMaxNano: TON('500') },
      chainTimeSec,
      maxSignLagSec: 90,
      sign: () => {
        signed += 1;
        throw new Error('reached sign()');
      },
    });
    const exact = validUntilSec + LINK_EXPIRY_RESERVE_SEC;
    await expect(t.ton.transfers.signAndStore(request(exact - 1))).resolves.toEqual({
      kind: 'LINK_EXPIRED',
    });
    expect(signed).toBe(0);
    await expect(t.ton.transfers.signAndStore(request(exact))).rejects.toThrow('reached sign()');
    expect(signed).toBe(1);
    // Neither call wrote anything: the attempt still lives, no transfer.
    const rows = await rowsOf(t.db, fixture);
    expect(rows.attempt).toMatchObject({ status: 'SENDING' });
    expect(rows.transfer).toBeNull();
  });

  it('pay: a link that ends before the message could land -> NOT_SENT LINK_EXPIRED, no broadcast', async () => {
    pinChain(t.gateway, 0);
    const fixture = await t.order();
    const result = await t.ton.sender.pay({
      ...payRequest(fixture),
      linkValidUntilSec: nowSec() + 30,
    });
    expect(result).toEqual({ status: 'NOT_SENT', reason: 'LINK_EXPIRED' });
    const rows = await rowsOf(t.db, fixture);
    expect(rows.transfer).toBeNull();
    // The TON module leaves the attempt to the core (FAILED there, not counted, a new prepare).
    expect(rows.attempt).toMatchObject({ status: 'SENDING', error: null });
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it('a WALLET_BUSY backoff that outlives the link: the retry signs nothing', async () => {
    pinChain(t.gateway, 0);
    const fixture = await t.order();
    // Valid when asked: 60 s valid_until + 30 s reserve + 10 s to spare.
    const request = { ...payRequest(fixture), linkValidUntilSec: nowSec() + 100 };
    const lease = await t.ton.moduleRef.get<TonWalletLock>(TON_WALLET_LOCK).acquire();
    expect(lease).not.toBeNull();
    try {
      expect(await t.ton.sender.pay(request)).toEqual({
        status: 'NOT_SENT',
        reason: 'WALLET_BUSY',
      });
    } finally {
      await lease?.release();
    }
    // The backoff took 20 s of chain time: the message would now land after the deadline.
    pinChain(t.gateway, 20);
    expect(await t.ton.sender.pay(request)).toEqual({ status: 'NOT_SENT', reason: 'LINK_EXPIRED' });
    expect((await rowsOf(t.db, fixture)).transfer).toBeNull();
    expect(t.gateway.callCount('sendBoc')).toBe(0);
  });

  it('a link with time to spare pays as before (the check costs a valid payout nothing)', async () => {
    pinChain(t.gateway, 0);
    const fixture = await t.order();
    const result = await t.ton.sender.pay({
      ...payRequest(fixture),
      linkValidUntilSec: nowSec() + 600,
    });
    expect(result.status).toBe('DELIVERED');
    expect(t.gateway.callCount('sendBoc')).toBe(1);
  });
});
