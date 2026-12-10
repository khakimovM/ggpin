import { MANUAL_FX_SOURCE, derivedFxSource } from '@repo/shared';
import { useOpsE2e } from '../../../cli/__tests__/ops-e2e.harness';
import { FxAdminRepository } from '../fx-admin.repository';

// K1 CR I-1: `manualDerivedExtremes` reads a derived TON_UZS row only when its whole source is
// `derived:<TON_USDT id>*<USDT_UZS id>` (DERIVED_FX_SOURCE_PATTERN). The old prefix test with
// `split_part` also took `derived:<a>*<b>*junk` as the pair `<a>*<b>`, so such a row could become
// the 24 h jump reference of `fx:set`. Real Postgres: the pattern is evaluated by the database.
// The rows sit three days back, in a window of their own, and are removed after every test.

const t = useOpsE2e();
const HOUR = 3_600_000;
const written: string[] = [];

async function row(pair: string, rate: string, source: string, createdAt: Date): Promise<string> {
  const created = await t.db().fxRate.create({ data: { pair, rate, source, createdAt } });
  written.push(created.id);
  return created.id;
}

afterEach(async () => {
  // Derived rows first: nothing references them, and they name the manual rows in `source`.
  await t.db().fxRate.deleteMany({ where: { id: { in: written }, pair: 'TON_UZS' } });
  await t.db().fxRate.deleteMany({ where: { id: { in: written } } });
  written.length = 0;
});

describe('FxAdminRepository.manualDerivedExtremes: the strict derived source (K1 CR I-1)', () => {
  const at = () => new Date(Date.now() - 72 * HOUR);
  const window = (base: Date) =>
    [new Date(base.getTime() - HOUR), new Date(base.getTime() + HOUR)] as const;

  async function parents(base: Date): Promise<readonly [string, string]> {
    const ton = await row('TON_USDT', '3.2', MANUAL_FX_SOURCE, base);
    const usdt = await row('USDT_UZS', '12500', MANUAL_FX_SOURCE, base);
    return [ton, usdt];
  }

  it('a well-formed derived row is the window, rows with extra text are not', async () => {
    const base = at();
    const [ton, usdt] = await parents(base);
    const good = await row('TON_UZS', '40000', derivedFxSource(ton, usdt), base);
    // Each would be the window's highest or lowest rate if it were read.
    await row('TON_UZS', '90000', `${derivedFxSource(ton, usdt)}*junk`, base);
    await row('TON_UZS', '10', `derived:${ton}*${usdt}*${usdt}`, base);
    await row('TON_UZS', '95000', `derived:${ton}*${usdt} `, base);
    await row('TON_UZS', '5', `Derived:${ton}*${usdt}`, base);

    const [since, notAfter] = window(base);
    const repo = t.app().get(FxAdminRepository);
    const rows = await repo.manualDerivedExtremes(t.db(), since, notAfter);
    expect(rows.map((r) => r.id)).toEqual([good]);
  });

  it('only malformed derived rows: no history at all', async () => {
    const base = at();
    const [ton, usdt] = await parents(base);
    await row('TON_UZS', '90000', `${derivedFxSource(ton, usdt)}*junk`, base);

    const [since, notAfter] = window(base);
    const repo = t.app().get(FxAdminRepository);
    expect(await repo.manualDerivedExtremes(t.db(), since, notAfter)).toEqual([]);
  });
});
