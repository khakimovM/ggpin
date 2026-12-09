import { PrismaService } from '../../infra/prisma/prisma.service';
import { BETA_DELIVERY_SLA_MS } from '../../modules/ops-stats/beta-gates';
import {
  BetaStatsRepository,
  readOnlySnapshot,
  type DeliveredMoneyRow,
  type StatsPeriod,
} from '../../modules/ops-stats/beta-stats.repository';
import { buildOrders } from './beta-stats.fixtures';
import { useOpsE2e } from './ops-e2e.harness';

// stats:beta edges on the real database (K10 review minors): the snapshot transaction is READ ONLY
// by PostgreSQL itself, the delivered-money keyset walks several batches without a gap or a repeat,
// and a date flag cuts exactly at Tashkent midnight (19:00:00.000Z). Figures are deltas over fixed
// windows (the shared *_test database holds other suites' rows; jest runs the suites in band).

const t = useOpsE2e();
const HOUR = 3_600_000;
let window: StatsPeriod;

beforeAll(async () => {
  const rows = await t.db().$queryRaw<{ now: Date }[]>`SELECT now() AS "now"`;
  const now = rows[0]?.now ?? new Date();
  window = { from: new Date(now.getTime() - HOUR), to: new Date(now.getTime() + HOUR) };
  await buildOrders(t);
}, 120_000);

describe('the snapshot transaction', () => {
  it('is READ ONLY: PostgreSQL reports it and refuses a write (SQLSTATE 25006)', async () => {
    const client = t.app().get(PrismaService).client;
    const flag = await readOnlySnapshot(
      client,
      (tx) => tx.$queryRaw<{ transaction_read_only: string }[]>`SHOW transaction_read_only`,
    );
    expect(flag[0]?.transaction_read_only).toBe('on');
    await expect(
      readOnlySnapshot(
        client,
        (tx) => tx.$executeRaw`UPDATE "Setting" SET "key" = "key" WHERE false`,
      ),
    ).rejects.toThrow(/read-only transaction|25006/);
  });
});

describe('the delivered-money keyset', () => {
  const walk = async (batchSize: number) => {
    const batches: (readonly DeliveredMoneyRow[])[] = [];
    await t
      .app()
      .get(BetaStatsRepository)
      .snapshot({
        period: window,
        now: new Date(),
        slaMs: BETA_DELIVERY_SLA_MS,
        batchSize,
        onDelivered: (rows) => batches.push(rows),
      });
    return batches;
  };

  it('a batch of 1 walks every delivered order once, in (createdAt, id) order', async () => {
    const small = await walk(1);
    const whole = await walk(500);
    const ids = small.flat().map((r) => r.id);
    expect(small.length).toBeGreaterThanOrEqual(3);
    expect(small.every((b) => b.length === 1)).toBe(true);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(whole.flat().map((r) => r.id));
    const keys = small.flat().map((r) => [r.createdAt.getTime(), r.id] as const);
    for (let i = 1; i < keys.length; i += 1) {
      const [prev, cur] = [keys[i - 1], keys[i]];
      if (prev === undefined || cur === undefined) continue;
      expect(cur[0] > prev[0] || (cur[0] === prev[0] && cur[1] > prev[1])).toBe(true);
    }
  });
});

describe('a date flag cuts at Tashkent midnight', () => {
  // Intents dated by the test (PaymentIntent.createdAt is the writer's): the last millisecond of
  // 2001-03-04 in Tashkent and the first of 2001-03-05. Far in the past, so no other suite's row
  // is near them; a rerun adds its own pair, hence deltas.
  const LAST_OF_4TH = new Date('2001-03-04T18:59:59.999Z');
  const FIRST_OF_5TH = new Date('2001-03-04T19:00:00.000Z');
  const day = (date: string) => ['stats:beta', '--from', date, '--to', date];
  const expired = async (date: string): Promise<number> => {
    const r = await t.run(day(date));
    expect(r.code).toBe(0);
    const line = r.out.find((l) => l.startsWith('topup.intents.EXPIRED.count='));
    return Number(line?.split('=')[1] ?? 'NaN');
  };

  it('18:59:59.999Z is the 4th, 19:00:00.000Z the 5th (each day exactly one more row)', async () => {
    const before = { fourth: await expired('2001-03-04'), fifth: await expired('2001-03-05') };
    const userId = await t.user();
    const card = await t.card();
    for (const [createdAt, amountTiyin] of [
      [LAST_OF_4TH, 3_000_100n],
      [FIRST_OF_5TH, 3_000_200n],
    ] as const) {
      await t.intent(userId, { cardId: card.id, amountTiyin, status: 'EXPIRED', createdAt });
    }
    expect(await expired('2001-03-04')).toBe(before.fourth + 1);
    expect(await expired('2001-03-05')).toBe(before.fifth + 1);
  });
});
