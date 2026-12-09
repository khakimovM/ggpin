import { describe, expect, it } from 'vitest';
import { db } from './client';
import { asRole, failure, type Tx } from './production-roles';

// FxRate under the production roles (security audit M-1 and L-1, K1): deploy/postgres/grants.sql
// lets the api write only what `fx:set` writes (the owner's 'manual' rows and the derived TON_UZS
// with at least one owner's parent) and the worker every other label, never 'manual'; both only
// with a "createdAt" within 5 s of the database clock. Each case runs as the role inside one
// transaction that always rolls back (production-roles.ts); setup.ts truncates between tests.

const RLS = /row-level security/;
let seq = 0;
const id = (tag: string): string => `fx-roles-${tag}-${String(process.pid)}-${String(++seq)}`;

/** A row stamped `offset` (an SQL interval) away from the database clock, as the current role. */
async function insertRate(
  tx: Pick<Tx, '$executeRaw'>,
  row: { id: string; pair: string; rate: string; source: string },
  offset = '0 seconds',
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO "FxRate" ("id", "pair", "rate", "source", "createdAt")
    VALUES (${row.id}, ${row.pair}, ${row.rate}, ${row.source},
            timezone('UTC', clock_timestamp()) + ${offset}::interval)`;
}

/** Committed parent rows (as the table owner, like the live sync and an earlier `fx:set`). */
async function parent(pair: 'TON_USDT' | 'USDT_UZS', source: string): Promise<string> {
  const rowId = id(pair);
  await insertRate(db, { id: rowId, pair, rate: pair === 'TON_USDT' ? '3.5' : '12700', source });
  return rowId;
}

const derived = (tonId: string, usdtId: string) => ({
  id: id('derived'),
  pair: 'TON_UZS',
  rate: '44450',
  source: `derived:${tonId}*${usdtId}`,
});

describe('FxRate writes of ggpin_api (fx:set only)', () => {
  it('writes a manual USDT_UZS and a derived TON_UZS of it and the live TON_USDT', async () => {
    const liveTon = await parent('TON_USDT', 'live:tonapi+binance');
    const error = await asRole('api', async (tx) => {
      const manual = id('manual');
      await insertRate(tx, { id: manual, pair: 'USDT_UZS', rate: '12700', source: 'manual' });
      await insertRate(tx, derived(liveTon, manual));
    });
    expect(failure(error)).toBe('undefined');
  });

  it('refuses a live row of either pair', async () => {
    for (const [pair, source] of [
      ['TON_USDT', 'live:tonapi+binance'],
      ['USDT_UZS', 'live:cbu'],
    ] as const) {
      const error = await asRole('api', (tx) =>
        insertRate(tx, { id: id('live'), pair, rate: '3.5', source }),
      );
      expect(failure(error)).toMatch(RLS);
    }
  });

  it('refuses a derived row of two live parents, and of an unknown or simulated parent', async () => {
    const liveTon = await parent('TON_USDT', 'live:tonapi+binance');
    const liveUsdt = await parent('USDT_UZS', 'live:cbu');
    const simUsdt = await parent('USDT_UZS', 'simulator');
    const manualTon = await parent('TON_USDT', 'manual');
    for (const row of [
      derived(liveTon, liveUsdt),
      derived(manualTon, simUsdt),
      derived(manualTon, 'missing'),
      // The parents swapped: the first must be the TON_USDT row.
      derived(liveUsdt, manualTon),
      // A third part would still split into a manual and a live id.
      { ...derived(manualTon, liveUsdt), source: `derived:${manualTon}*${liveUsdt}*x` },
    ]) {
      const error = await asRole('api', (tx) => insertRate(tx, row));
      expect(failure(error)).toMatch(RLS);
    }
  });

  it('refuses a manual TON_UZS and any other label', async () => {
    for (const row of [
      { pair: 'TON_UZS', rate: '44450', source: 'manual' },
      { pair: 'USDT_UZS', rate: '12700', source: 'simulator' },
      { pair: 'USDT_UZS', rate: '12700', source: 'Manual' },
    ]) {
      const error = await asRole('api', (tx) => insertRate(tx, { id: id('other'), ...row }));
      expect(failure(error)).toMatch(RLS);
    }
  });

  it('refuses a back- or forward-dated manual row (L-1)', async () => {
    for (const offset of ['-1 hour', '-6 seconds', '6 seconds', '1 day']) {
      const error = await asRole('api', (tx) =>
        insertRate(
          tx,
          { id: id('dated'), pair: 'USDT_UZS', rate: '12700', source: 'manual' },
          offset,
        ),
      );
      expect(failure(error)).toMatch(RLS);
    }
  });
});

describe('FxRate writes of ggpin_fulfillment (the price sync)', () => {
  it('writes the live rows and their derived TON_UZS (stamped by the database)', async () => {
    const error = await asRole('fulfillment', async (tx) => {
      const ton = id('ton');
      const usdt = id('usdt');
      // A wrong worker clock: the trigger re-stamps live rows before the policy checks them.
      await insertRate(
        tx,
        { id: ton, pair: 'TON_USDT', rate: '3.5', source: 'live:tonapi+binance' },
        '-1 hour',
      );
      await insertRate(tx, { id: usdt, pair: 'USDT_UZS', rate: '12700', source: 'live:cbu' });
      await insertRate(tx, derived(ton, usdt), '1 hour');
    });
    expect(failure(error)).toBe('undefined');
  });

  it('writes simulator rows (development)', async () => {
    const error = await asRole('fulfillment', (tx) =>
      insertRate(tx, { id: id('sim'), pair: 'USDT_UZS', rate: '12700', source: 'simulator' }),
    );
    expect(failure(error)).toBe('undefined');
  });

  it("refuses a manual row and a derived row with an owner's parent", async () => {
    const manualTon = await parent('TON_USDT', 'manual');
    const liveUsdt = await parent('USDT_UZS', 'live:cbu');
    for (const row of [
      { id: id('manual'), pair: 'USDT_UZS', rate: '12700', source: 'manual' },
      derived(manualTon, liveUsdt),
    ]) {
      const error = await asRole('fulfillment', (tx) => insertRate(tx, row));
      expect(failure(error)).toMatch(RLS);
    }
  });

  it('refuses a back-dated non-live row (L-1)', async () => {
    const error = await asRole('fulfillment', (tx) =>
      insertRate(
        tx,
        { id: id('sim'), pair: 'USDT_UZS', rate: '12700', source: 'simulator' },
        '-1 hour',
      ),
    );
    expect(failure(error)).toMatch(RLS);
  });

  it('still reads every row (SELECT policy)', async () => {
    await parent('TON_USDT', 'manual');
    await parent('USDT_UZS', 'live:cbu');
    for (const role of ['api', 'fulfillment'] as const) {
      const error = await asRole(role, async (tx) => {
        const rows = await tx.fxRate.count();
        if (rows !== 2) throw new Error(`${role} sees ${String(rows)} rows`);
      });
      expect(failure(error)).toBe('undefined');
    }
  });
});
