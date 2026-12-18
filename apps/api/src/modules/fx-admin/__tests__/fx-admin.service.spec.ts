import { MANUAL_FX_SOURCE, MAX_CLOCK_SKEW_MS } from '@repo/shared';
import type { OwnerOtpVerifier } from '../../../common/admin/owner-otp/owner-otp.verifier';
import type { Clock } from '../../../common/clock/clock';
import type { Db } from '../../../infra/prisma/db';
import type { OrderAdminEffects } from '../../orders/admin/order-admin-effects';
import { cliChannelForCliModule } from '../../orders/admin/operator-channel';
import type { FxAdminRepository, FxRow } from '../fx-admin.repository';
import { FxAdminService } from '../fx-admin.service';
import { FX_SET_MAX_CLOCK_DRIFT_MS } from '../fx-set.write';

// Delta CR 1 (K1, D-35 (g)): fx:set runs on the DATABASE clock. One clock_timestamp() read inside
// the transaction is the plan's `now` and every written row's createdAt (the manual row and its
// derived TON_UZS); a CLI host more than FX_SET_MAX_CLOCK_DRIFT_MS off the database is refused.

const DB_NOW = new Date('2026-12-09T08:00:00.000Z');
const IN_TX_NOW = new Date('2026-12-09T08:00:00.250Z');
const tx = { tx: true } as unknown as Db;
const client = { client: true } as unknown as Db;
const at = (ms: number): Date => new Date(DB_NOW.getTime() + ms);

function service(hostNow: Date) {
  const usdt: FxRow = {
    id: 'fx-usdt',
    pair: 'USDT_UZS',
    rate: '12800',
    source: MANUAL_FX_SOURCE,
    createdAt: at(-60_000),
  };
  const inserted: { pair: string; source: string; createdAt: Date }[] = [];
  const repo = {
    client,
    transaction: jest.fn((fn: (db: Db) => Promise<unknown>) => fn(tx)),
    lockFxSet: jest.fn().mockResolvedValue(undefined),
    dbNow: jest.fn((db: Db) => Promise.resolve(db === tx ? IN_TX_NOW : DB_NOW)),
    manualSetAfter: jest.fn().mockResolvedValue(false),
    // 3.0 within 10% of the window's only TON_USDT rate, and its derived rate likewise: no flags.
    manualExtremes: jest
      .fn()
      .mockResolvedValue([{ ...usdt, id: 'fx-ton', rate: '3', pair: 'TON_USDT' }]),
    manualDerivedExtremes: jest
      .fn()
      .mockResolvedValue([{ ...usdt, id: 'fx-d', pair: 'TON_UZS', rate: '38400' }]),
    latestTrusted: jest.fn((_db: Db, pair: string) =>
      Promise.resolve(pair === 'USDT_UZS' ? usdt : null),
    ),
    latest: jest.fn().mockResolvedValue(null),
    latestLive: jest.fn().mockResolvedValue(null),
    latestDerived: jest.fn().mockResolvedValue(null),
    insert: jest.fn((_db: Db, data: { pair: string; source: string; createdAt: Date }) => {
      inserted.push(data);
      return Promise.resolve({ id: `row-${String(inserted.length)}`, rate: '3', ...data });
    }),
    createAudit: jest.fn().mockResolvedValue({ id: 'audit-1' }),
  };
  const clock: Clock = { now: () => hostNow };
  const otp = { verifyIfGiven: jest.fn().mockResolvedValue(false) };
  const effects = { adminAction: jest.fn().mockResolvedValue(true) };
  const fx = new FxAdminService(
    repo as unknown as FxAdminRepository,
    otp as unknown as OwnerOtpVerifier,
    effects as unknown as OrderAdminEffects,
    clock,
    cliChannelForCliModule(),
  );
  return { fx, repo, inserted };
}

const INPUT = { pair: 'TON_USDT', rate: '3', reason: 'bank board', operator: 'owner' };

describe('FxAdminService (database clock)', () => {
  it('stamps the manual row and the derived TON_UZS with the one in-transaction database clock', async () => {
    const { fx, repo, inserted } = service(at(5_000));
    const out = await fx.set(INPUT);
    expect(out.derived).not.toBeNull();
    expect(inserted.map((r) => [r.pair, r.createdAt])).toEqual([
      ['TON_USDT', IN_TX_NOW],
      ['TON_UZS', IN_TX_NOW],
    ]);
    // The locked re-plan ran on the same reading (TOO_SOON window from it).
    expect(repo.manualSetAfter).toHaveBeenLastCalledWith(tx, 'TON_USDT', at(250 - 60_000));
    expect(repo.dbNow).toHaveBeenCalledWith(tx);
    expect(repo.lockFxSet.mock.invocationCallOrder[0]).toBeLessThan(
      repo.dbNow.mock.invocationCallOrder[1] ?? 0,
    );
  });

  it('the preview plans on the database clock, not the host clock', async () => {
    const { fx, repo } = service(at(-20_000));
    await fx.preview({ pair: 'TON_USDT', rate: '3' });
    expect(repo.dbNow).toHaveBeenCalledWith(client);
    expect(repo.manualSetAfter).toHaveBeenCalledWith(client, 'TON_USDT', at(-60_000));
  });

  it('a host clock more than the drift away (either side) is CLOCK_SKEW; nothing is written', async () => {
    expect(FX_SET_MAX_CLOCK_DRIFT_MS).toBe(MAX_CLOCK_SKEW_MS / 2);
    for (const off of [FX_SET_MAX_CLOCK_DRIFT_MS + 1, -(FX_SET_MAX_CLOCK_DRIFT_MS + 1)]) {
      const { fx, repo } = service(at(off));
      await expect(fx.set(INPUT)).rejects.toMatchObject({
        details: { field: 'clock', reason: 'CLOCK_SKEW' },
      });
      await expect(fx.preview({ pair: 'TON_USDT', rate: '3' })).rejects.toMatchObject({
        details: { reason: 'CLOCK_SKEW' },
      });
      expect(repo.insert).not.toHaveBeenCalled();
      expect(repo.transaction).not.toHaveBeenCalled();
    }
    // Exactly at the drift is accepted.
    const edge = service(at(FX_SET_MAX_CLOCK_DRIFT_MS));
    await expect(edge.fx.preview({ pair: 'TON_USDT', rate: '3' })).resolves.toMatchObject({
      flags: '',
    });
  });
});
