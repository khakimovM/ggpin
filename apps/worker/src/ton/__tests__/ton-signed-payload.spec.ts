import type { PrismaService } from '../../infra/prisma/prisma.service';
import { SignedPayloadMismatchError } from '../ton-order-sign-checks';
import {
  TonTransferRepository,
  type StoreOrder,
  type StoreRequest,
} from '../ton-transfer.repository';

// Delta CR #1: the duplicate checks run for the order's payload hash, the transfer stores the hash
// of the body actually signed. A difference is a programmer error: thrown inside the signing
// transaction, so nothing is written (no reference, no transfer) and nothing can be broadcast.
// Every database step before the signature is faked here: only the order of the last steps counts.

jest.mock('../ton-sign-guards', () => {
  const actual: Record<string, unknown> = jest.requireActual('../ton-sign-guards');
  return {
    ...actual,
    gate: jest.fn(() => Promise.resolve({ ok: true })),
    databaseLagSec: jest.fn(() => Promise.resolve(0)),
    spentLast24h: jest.fn(() => Promise.resolve(0n)),
  };
});

jest.mock('../ton-order-sign-checks', () => {
  const actual: Record<string, unknown> = jest.requireActual('../ton-order-sign-checks');
  return { ...actual, orderSignRefusal: jest.fn(() => Promise.resolve(null)) };
});

// K8: no open SENT_ELSEWHERE incident (its own test: ton-wallet-compromise.spec.ts).
jest.mock('../ton-wallet-compromise', () => {
  const actual: Record<string, unknown> = jest.requireActual('../ton-wallet-compromise');
  return { ...actual, walletCompromiseRefusal: jest.fn(() => Promise.resolve(null)) };
});

const CHECKED = 'a'.repeat(64);
const TO = `0:${'b'.repeat(64)}`;

function fakeDb() {
  const create = jest.fn((_args: unknown) => Promise.resolve({ id: 'transfer' }));
  const updateMany = jest.fn((_args: unknown) => Promise.resolve({ count: 1 }));
  const tx = {
    tonTransfer: { findFirst: jest.fn(() => Promise.resolve(null)), create },
    fulfillmentAttempt: { updateMany },
  };
  const client = { $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
  const prisma = { client } as unknown as Pick<PrismaService, 'client'>;
  return { repository: new TonTransferRepository(prisma), create, updateMany };
}

function requestOf(signedPayloadHash: string): StoreRequest {
  const order: StoreOrder = {
    orderId: 'order',
    attemptId: 'attempt',
    allowedTo: new Set([TO]),
    linkValidUntilSec: null,
    payloadHash: CHECKED,
  };
  return {
    order,
    network: 'testnet',
    walletAddress: `0:${'c'.repeat(64)}`,
    toAddress: TO,
    amountNano: 1n,
    seqno: 1,
    validUntilSec: 2_000_000_000,
    limits: { perOrderMaxNano: 10n, dailyMaxNano: 10n },
    chainTimeSec: 2_000_000_000,
    maxSignLagSec: 5,
    sign: () => ({
      boc: Buffer.from('boc'),
      bocBase64: 'Ym9j',
      extMsgHash: 'd'.repeat(64),
      payloadHash: signedPayloadHash,
    }),
  };
}

describe('signAndStore: the signed payload is the checked one (delta CR #1)', () => {
  it('a different signed hash throws before any write: no reference, no transfer', async () => {
    const { repository, create, updateMany } = fakeDb();
    await expect(repository.signAndStore(requestOf('e'.repeat(64)))).rejects.toBeInstanceOf(
      SignedPayloadMismatchError,
    );
    expect(updateMany).not.toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(0);
  });

  it('the same hash is stored as signed', async () => {
    const { repository, create, updateMany } = fakeDb();
    await expect(repository.signAndStore(requestOf(CHECKED))).resolves.toMatchObject({
      kind: 'STORED',
    });
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledTimes(1);
    expect(create.mock.calls[0]?.[0]).toMatchObject({ data: { payloadHash: CHECKED } });
  });
});
