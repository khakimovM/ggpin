import { MANUAL_FX_SOURCE } from '@repo/shared';
import { CLOCK, type Clock } from '../../common/clock/clock';
import { FX_SET_MAX_CLOCK_DRIFT_MS } from '../../modules/fx-admin/fx-admin.service';
import { useOpsE2e } from './ops-e2e.harness';

// Delta CR 1 (K1, D-35 (g)) on the real database: fx:set stamps its rows with the DATABASE clock
// (one clock_timestamp() read in its transaction), never with the CLI host's, so the owner's rows
// and the live rows (stamped by the k1_live_price_db_clock trigger) are ordered on one clock. A host
// whose clock is more than FX_SET_MAX_CLOCK_DRIFT_MS off is refused (CLOCK_SKEW), nothing written.
// Like ops-cli-fx.e2e-spec.ts, this file removes the `manual` rows around every test.

afterAll(() => removeManualRows());
const t = useOpsE2e();
const WHO = ['--reason', 'exchange rate from the bank board', '--operator', 'e2e-owner'];
const set = (pair: string, rate: string) => ['fx:set', '--pair', pair, '--rate', rate, ...WHO];

async function removeManualRows(): Promise<void> {
  const ids = (
    await t.db().fxRate.findMany({ where: { source: MANUAL_FX_SOURCE }, select: { id: true } })
  ).map((r) => r.id);
  for (const id of ids) {
    await t.db().fxRate.deleteMany({ where: { pair: 'TON_UZS', source: { contains: id } } });
  }
  await t.db().fxRate.deleteMany({ where: { id: { in: ids } } });
}
beforeEach(removeManualRows);

async function dbNow(): Promise<number> {
  const [row] = await t.db().$queryRaw<{ ms: bigint }[]>`
    SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS "ms"`;
  return Number(row?.ms ?? 0n);
}

function fields(out: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    out
      .filter((l) => l.indexOf('=') > 0)
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]),
  );
}

/** The CLI host's clock `offMs` away from the database's for the run. */
async function hostClockOff(offMs: number) {
  const at = new Date((await dbNow()) + offMs);
  return jest.spyOn(t.app().get<Clock>(CLOCK), 'now').mockReturnValue(at);
}

describe('fx:set on the database clock (delta CR 1)', () => {
  it('the manual row and its derived TON_UZS carry the database clock, not the host clock', async () => {
    // A fresh USDT_UZS for the derivation, then TON_USDT with the host clock 20 s ahead (allowed).
    const usdt = await t.run(set('USDT_UZS', '12800'), ['12800', t.codeFor('fx USDT_UZS 12800')]);
    expect(usdt.code).toBe(0);
    const spy = await hostClockOff(FX_SET_MAX_CLOCK_DRIFT_MS - 10_000);
    const before = await dbNow();
    let out: Awaited<ReturnType<typeof t.run>>;
    try {
      out = await t.run(set('TON_USDT', '3'), ['3', t.codeFor('fx TON_USDT 3')]);
    } finally {
      spy.mockRestore();
    }
    const after = await dbNow();
    expect(out.err).toEqual([]);
    expect(out.code).toBe(0);
    const done = fields(out.out);
    const row = await t.db().fxRate.findUniqueOrThrow({ where: { id: done['fxRate'] ?? '' } });
    const derivedId = (done['derived'] ?? '').split(' ')[0] ?? '';
    const derived = await t.db().fxRate.findUniqueOrThrow({ where: { id: derivedId } });
    // One reading for both rows, inside [before, after] of the database clock: never host + 20 s.
    expect(derived.createdAt).toEqual(row.createdAt);
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.createdAt.getTime()).toBeLessThanOrEqual(after);
  });

  it('a host clock more than the drift off the database (either side) is CLOCK_SKEW; nothing written', async () => {
    for (const off of [FX_SET_MAX_CLOCK_DRIFT_MS + 5_000, -(FX_SET_MAX_CLOCK_DRIFT_MS + 5_000)]) {
      const spy = await hostClockOff(off);
      let out: Awaited<ReturnType<typeof t.run>>;
      try {
        out = await t.run(set('USDT_UZS', '12800'), ['12800', '']);
      } finally {
        spy.mockRestore();
      }
      expect(out.code).toBe(1);
      expect(out.asked).toEqual([]); // refused at the preview, before anything is asked
      expect(out.err.join('\n')).toContain('CLOCK_SKEW');
    }
    expect(await t.db().fxRate.count({ where: { source: MANUAL_FX_SOURCE } })).toBe(0);
  });
});
