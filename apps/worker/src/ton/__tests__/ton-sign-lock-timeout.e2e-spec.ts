import type { PrismaClient } from '@repo/db';
import { TON_COMPROMISE_LOCK_KEY, parseMajor } from '@repo/shared';
import type { StoreRequest } from '../ton-transfer.repository';
import { COMPROMISE_LOCK_WAIT_MS, SIGN_TX } from '../ton-wallet-compromise';
import { payRequest, payee, rowsOf, transfersOf } from './ton-e2e.fixtures';
import { useTonE2e } from './ton-e2e.harness';

// K8 security audit L-a on the real database: another session holds the K8 advisory lock
// EXCLUSIVE (what a compromised runtime role's session-level pg_advisory_lock would do; the
// server's lock_timeout is 0). The signing transaction gives up after COMPROMISE_LOCK_WAIT_MS with
// 55P03: K8_LOCK_BUSY (SA L1: its own reason, not WALLET_BUSY), nothing signed, stored or broadcast, the order untouched. Once the
// lock is released the very same order is signed and delivered.
// Elapsed times are loose on purpose: lock_timeout runs on the Docker VM's clock, which a dev
// machine steps back by seconds now and then (memory: WSL clock jumps).

const t = useTonE2e();

interface HeldLock {
  release(): Promise<void>;
}

/** Another session takes the K8 lock EXCLUSIVE and keeps it until `release`. */
async function holdExclusive(db: PrismaClient): Promise<HeldLock> {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let taken: () => void = () => undefined;
  const lockTaken = new Promise<void>((resolve) => {
    taken = resolve;
  });
  const done = db.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${TON_COMPROMISE_LOCK_KEY}, 0))`;
      taken();
      await released;
    },
    { timeout: 60_000 },
  );
  await Promise.race([lockTaken, done]);
  return {
    release: async () => {
      release();
      await done;
    },
  };
}

/** Runs `work` and its duration in ms (Node's clock). */
async function timed<T>(work: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const started = Date.now();
  const value = await work();
  return { value, ms: Date.now() - started };
}

describe('TON signing while the K8 lock is held EXCLUSIVE elsewhere (security audit L-a)', () => {
  it('the payout answers K8_LOCK_BUSY after the lock wait, signs nothing; released: delivered', async () => {
    const order = await t.order();
    const lock = await holdExclusive(t.db);
    try {
      const { value, ms } = await timed(() => t.ton.sender.pay(payRequest(order)));
      expect(value).toEqual({ status: 'NOT_SENT', reason: 'K8_LOCK_BUSY' });
      // It did wait for the lock, and 55P03 (not the client timer of the transaction) ended it.
      expect(ms).toBeGreaterThanOrEqual(COMPROMISE_LOCK_WAIT_MS - 2_000);
      expect(ms).toBeLessThan(SIGN_TX.timeout);
      const rows = await rowsOf(t.db, order);
      expect(rows.transfer).toBeNull();
      expect(rows.attempt).toMatchObject({ status: 'SENDING', externalRef: null });
      expect(rows.order.status).toBe('PROCESSING');
      expect(await transfersOf(t.db, t.wallet.rawAddress)).toHaveLength(0);
      expect(t.gateway.callCount('sendBoc')).toBe(0);
    } finally {
      await lock.release();
    }
    // The job's retry after the lock is free: signed once, delivered.
    expect((await t.ton.sender.pay(payRequest(order))).status).toBe('DELIVERED');
    expect(t.gateway.callCount('sendBoc')).toBe(1);
    expect(await transfersOf(t.db, t.wallet.rawAddress)).toHaveLength(1);
  }, 45_000);

  it('the self-test path (signAndStore, no order): K8_LOCK_BUSY, the signer never called', async () => {
    let signs = 0;
    const now = Math.floor(Date.now() / 1_000);
    const request: StoreRequest = {
      order: null,
      network: 'testnet',
      walletAddress: t.wallet.rawAddress,
      toAddress: payee(),
      amountNano: parseMajor('TON', '0.01'),
      seqno: 0,
      validUntilSec: now + 60,
      limits: { perOrderMaxNano: parseMajor('TON', '50'), dailyMaxNano: parseMajor('TON', '500') },
      chainTimeSec: now,
      maxSignLagSec: 90,
      sign: () => {
        signs += 1;
        throw new Error('must not sign');
      },
    };
    const lock = await holdExclusive(t.db);
    try {
      const { value, ms } = await timed(() => t.ton.transfers.signAndStore(request));
      expect(value).toEqual({ kind: 'K8_LOCK_BUSY' });
      expect(ms).toBeLessThan(SIGN_TX.timeout);
      expect(signs).toBe(0);
      expect(await transfersOf(t.db, t.wallet.rawAddress)).toHaveLength(0);
    } finally {
      await lock.release();
    }
  }, 45_000);
});
