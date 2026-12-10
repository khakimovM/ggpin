import { Logger } from '@nestjs/common';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { isLockNotAvailable } from '../ton-db-errors';
import { TonTransferRepository, type StoreRequest } from '../ton-transfer.repository';
import { SIGN_TX } from '../ton-wallet-compromise';

// K8 security audit L-a: the signing transaction waits for the K8 shared advisory lock at most
// COMPROMISE_LOCK_WAIT_MS; past it Postgres fails the lock statement with 55P03. The repository
// answers K8_LOCK_BUSY (the sender's NOT_SENT K8_LOCK_BUSY, SA L1: nothing signed, the job retries), never signs, and any
// other database error still propagates. The real wait on Postgres: ton-sign-lock-timeout.e2e-spec.ts.

/** The shape Prisma 7 with the pg driver adapter throws for a server error (recorded in the api). */
const adapterError = (originalCode: string): Error =>
  Object.assign(new Error('raw query failed'), {
    code: 'P2010',
    meta: { driverAdapterError: { cause: { kind: 'postgres', originalCode } } },
  });

describe('isLockNotAvailable (55P03)', () => {
  it('the driver adapter shape, a node-postgres error and a wrapped cause', () => {
    expect(isLockNotAvailable(adapterError('55P03'))).toBe(true);
    expect(isLockNotAvailable({ code: '55P03' })).toBe(true);
    expect(isLockNotAvailable(new Error('outer', { cause: adapterError('55P03') }))).toBe(true);
  });

  it('nothing else: a deadlock, a guard refusal, a statement timeout, a unique violation', () => {
    for (const code of ['40P01', 'GG001', '57014', '23505']) {
      expect(isLockNotAvailable(adapterError(code))).toBe(false);
    }
    expect(isLockNotAvailable({ code: 'P2002' })).toBe(false);
    expect(isLockNotAvailable(null)).toBe(false);
    expect(isLockNotAvailable('55P03')).toBe(false);
  });
});

/** A database whose K8 lock statement fails with `lockError`; every other statement answers. */
function fakeDb(lockError: Error) {
  const options: unknown[] = [];
  const tx = {
    $queryRaw: jest.fn((strings: readonly string[]) =>
      Promise.resolve(strings.join('?').includes('current_setting') ? [{ previous: '0' }] : [{}]),
    ),
    $executeRaw: jest.fn(() => Promise.reject(lockError)),
  };
  const client = {
    $transaction: (fn: (t: typeof tx) => Promise<unknown>, opts: unknown) => {
      options.push(opts);
      return fn(tx);
    },
  };
  const prisma = { client } as unknown as Pick<PrismaService, 'client'>;
  return { repository: new TonTransferRepository(prisma), options, tx };
}

/** A self-test request (no order: the K8 check is the first statement of the transaction). */
function selftest(): { request: StoreRequest; signed: () => number } {
  let signs = 0;
  const request: StoreRequest = {
    order: null,
    network: 'testnet',
    walletAddress: `0:${'c'.repeat(64)}`,
    toAddress: `0:${'b'.repeat(64)}`,
    amountNano: 1n,
    seqno: 1,
    validUntilSec: 2_000_000_000,
    limits: { perOrderMaxNano: 10n, dailyMaxNano: 10n },
    chainTimeSec: 2_000_000_000,
    maxSignLagSec: 5,
    sign: () => {
      signs += 1;
      throw new Error('must not sign');
    },
  };
  return { request, signed: () => signs };
}

describe('signAndStore: the K8 lock not had in time (L-a)', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('55P03 on the shared lock: K8_LOCK_BUSY, nothing signed, the signing timer above the wait', async () => {
    const { repository, options, tx } = fakeDb(adapterError('55P03'));
    const { request, signed } = selftest();
    await expect(repository.signAndStore(request)).resolves.toEqual({ kind: 'K8_LOCK_BUSY' });
    expect(signed()).toBe(0);
    expect(tx.$executeRaw).toHaveBeenCalledTimes(1);
    expect(options).toEqual([SIGN_TX]);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('nothing signed: no K8 lock within 5000 ms'),
    );
  });

  it('any other error of the lock statement is thrown, still unsigned', async () => {
    const failure = adapterError('57014');
    const { repository } = fakeDb(failure);
    const { request, signed } = selftest();
    await expect(repository.signAndStore(request)).rejects.toBe(failure);
    expect(signed()).toBe(0);
  });
});
