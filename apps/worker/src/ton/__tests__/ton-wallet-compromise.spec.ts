import { Logger } from '@nestjs/common';
import type { Tx } from '@repo/db';
import {
  basechainRawAddress,
  heldAlertRef,
  notifyJobSchema,
  TON_COMPROMISE_LOCK_KEY,
  workerRefCurrent,
  workerRefMatch,
} from '@repo/shared';
import { Address } from '@ton/core';
import { randomBytes } from 'node:crypto';
import { rawAddress } from '../ton-address';
import { noticeJob } from '../ton-notices';
import { hold } from '../ton-sign-guards';
import type { StoreOrder, StoreRequest } from '../ton-transfer.repository';
import { compromisedNotices, walletCompromiseRefusal } from '../ton-wallet-compromise';

// K8: the signing transaction's check for an open SENT_ELSEWHERE incident, with the database
// faked (the SQL itself runs in ton-sender-compromise.e2e-spec.ts). An open incident holds an
// ORDER payout (WALLET_COMPROMISED -> ADAPTER_ERROR) and refuses the self-test; none: go on.

jest.mock('../ton-sign-guards', () => {
  const actual: Record<string, unknown> = jest.requireActual('../ton-sign-guards');
  return { ...actual, hold: jest.fn(() => Promise.resolve()) };
});

const WALLET = `0:${'c'.repeat(64)}`;
const holdMock = jest.mocked(hold);

type Query = jest.Mock<Promise<readonly unknown[]>, unknown[]>;

/** The faked transaction; `calls` records the SQL of each raw statement in order. */
function txOf(rows: readonly unknown[]): { tx: Tx; query: Query; calls: string[] } {
  const calls: string[] = [];
  const sqlOf = (args: unknown[]): string => {
    const strings = args[0] as readonly string[];
    return strings.join('?');
  };
  const query: Query = jest.fn((...args: unknown[]) => {
    calls.push(sqlOf(args));
    return Promise.resolve(rows);
  });
  const execute = jest.fn((...args: unknown[]) => {
    calls.push(`${sqlOf(args)} [${String(args[1])}]`);
    return Promise.resolve(1);
  });
  return { tx: { $queryRaw: query, $executeRaw: execute } as unknown as Tx, query, calls };
}

function requestOf(order: StoreOrder | null): StoreRequest {
  return {
    order,
    network: 'testnet',
    walletAddress: WALLET,
    toAddress: `0:${'b'.repeat(64)}`,
    amountNano: 1n,
    seqno: 1,
    validUntilSec: 2_000_000_000,
    limits: { perOrderMaxNano: 10n, dailyMaxNano: 10n },
    chainTimeSec: 2_000_000_000,
    maxSignLagSec: 5,
    sign: () => {
      throw new Error('never signed here');
    },
  };
}

const ORDER: StoreOrder = {
  orderId: 'order',
  attemptId: 'attempt',
  allowedTo: new Set(),
  linkValidUntilSec: null,
  payloadHash: 'a'.repeat(64),
};

beforeEach(() => {
  holdMock.mockClear();
  jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
});

describe('walletCompromiseRefusal (K8)', () => {
  it('no open incident: null, nothing held', async () => {
    const { tx, query } = txOf([]);
    await expect(walletCompromiseRefusal(tx, requestOf(ORDER))).resolves.toBeNull();
    expect(query).toHaveBeenCalledTimes(1);
    expect(holdMock).not.toHaveBeenCalled();
  });

  it('an open incident holds the ORDER payout WALLET_COMPROMISED, with the wallet in the query', async () => {
    const { tx, query } = txOf([{ auditId: 'audit1', transferId: 'transfer1' }]);
    await expect(walletCompromiseRefusal(tx, requestOf(ORDER))).resolves.toEqual({
      kind: 'COMPROMISED',
      transferId: 'transfer1',
    });
    expect(holdMock).toHaveBeenCalledWith(tx, 'order', 'attempt', 'WALLET_COMPROMISED');
    const values: unknown[] = (query.mock.calls[0] ?? []).slice(1);
    expect(values).toContain(WALLET);
    expect(values).toContain('SENT_ELSEWHERE');
    expect(values).toContain('TON_WALLET_ROTATED');
  });

  it('SA L-2: the K8 advisory lock is taken SHARED before the incident is read', async () => {
    const { tx, calls } = txOf([]);
    await walletCompromiseRefusal(tx, requestOf(ORDER));
    expect(calls).toHaveLength(2);
    expect(calls[0]).toBe(
      `SELECT pg_advisory_xact_lock_shared(hashtextextended(?, 0)) [${TON_COMPROMISE_LOCK_KEY}]`,
    );
    expect(calls[1]).toContain('FROM "AuditLog" a');
  });

  it('the self-test (no order) is refused too, nothing to hold', async () => {
    const { tx } = txOf([{ auditId: 'audit1', transferId: null }]);
    await expect(walletCompromiseRefusal(tx, requestOf(null))).resolves.toEqual({
      kind: 'COMPROMISED',
      transferId: null,
    });
    expect(holdMock).not.toHaveBeenCalled();
  });
});

describe('compromisedNotices (K8, with the K6 grouped hold alert)', () => {
  // The hold's own time (the HELD event): the grouped `held` id names its reason and hour.
  const HELD_AT = Date.UTC(2030, 0, 1, 9, 30);
  const HELD_REF = heldAlertRef('ADAPTER_ERROR', HELD_AT);

  it('the hold notices plus the critical alert per held attempt, each a valid notify job', () => {
    const jobs = compromisedNotices('order1', 'attempt1', 'transfer1', HELD_AT).map(noticeJob);
    expect(HELD_REF).toBe(`ADAPTER_ERROR_${String(Math.floor(HELD_AT / 3_600_000))}`);
    expect(jobs).toEqual([
      { kind: 'ORDER_REVIEW', refId: 'order1' },
      { kind: 'OWNER_ALERT', alert: 'held', refId: HELD_REF },
      { kind: 'OWNER_ALERT', alert: 'tonWalletCompromised', refId: 'transfer1_attempt1' },
    ]);
    for (const job of jobs) expect(notifyJobSchema.safeParse(job).success).toBe(true);
  });

  it('the api reads both owner refs back: the held reason now, the incident transfer', () => {
    const transfer = 'tz4a98xxat96iws9zmbrgj3a';
    const attempt = 'pfh0haxfpzq6vptoxh0asnd2';
    const jobs = compromisedNotices('order1', attempt, transfer, HELD_AT).map(noticeJob);
    const held = workerRefMatch(jobs[1] ?? { kind: 'ORDER_REVIEW', refId: 'none' });
    expect(held?.subject).toEqual({ table: 'heldOrders', id: 'ADAPTER_ERROR' });
    expect(held !== null && workerRefCurrent(held, HELD_AT)).toBe(true);
    const compromised = workerRefMatch(jobs[2] ?? { kind: 'ORDER_REVIEW', refId: 'none' });
    expect(compromised?.subject).toEqual({ table: 'tonTransfer', id: transfer });
  });

  it('no transfer named: the hold notices only', () => {
    expect(compromisedNotices('order1', 'attempt1', null, HELD_AT).map(noticeJob)).toEqual([
      { kind: 'ORDER_REVIEW', refId: 'order1' },
      { kind: 'OWNER_ALERT', alert: 'held', refId: HELD_REF },
    ]);
  });
});

describe('basechainRawAddress agrees with @ton/core (the owner CLI parses without it)', () => {
  it('every spelling of random basechain accounts, and refuses the masterchain', () => {
    for (let i = 0; i < 50; i += 1) {
      const address = new Address(0, randomBytes(32));
      const raw = rawAddress(address);
      for (const bounceable of [true, false]) {
        for (const testOnly of [true, false]) {
          for (const urlSafe of [true, false]) {
            const text = address.toString({ bounceable, testOnly, urlSafe });
            expect(basechainRawAddress(text)).toBe(raw);
          }
        }
      }
      expect(basechainRawAddress(raw.toUpperCase())).toBe(raw);
      expect(basechainRawAddress(new Address(-1, address.hash).toString())).toBeNull();
    }
  });
});
