import { PrismaClient } from '@repo/db';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { OrderStateRepository } from '../order-state.repository';

// D-108: the production worker role (deploy/postgres/grants.sql, ggpin_fulfillment) may read two
// columns of "Quote", `id` and `costSnapshotId`, and before that release none. The REAL Prisma client
// runs here over a driver that answers like that role: the SQL Prisma sends is what is judged.
// No database is used; it is an e2e spec only because the Prisma runtime needs that Jest mode.
// - no grant yet: a TON order (Stars, Premium) loads, because no statement names "Quote";
// - no grant yet: a USDT order fails closed, before anything could be sent;
// - the grant: a USDT order loads, so no statement needs a third column.

const TEXT = 7;
const INT = 0;
const BIGINT = 1;
const DATE_TIME = 10;
const JSON_TYPE = 11;

type Cell = readonly [type: number, value: unknown];
const text = (value: string | null): Cell => [TEXT, value];
const when: Cell = [DATE_TIME, '2026-06-01T12:00:00.000+00:00'];

const tables = (costCurrency: string): Record<string, Record<string, Cell>> => ({
  Order: {
    id: text('order1'),
    number: [INT, 1],
    userId: text('user1'),
    quoteId: text('quote1'),
    productId: text('prod1'),
    skuId: text('sku1'),
    quantity: [INT, 60],
    recipient: [JSON_TYPE, '{"playerId":"0012345"}'],
    costCurrency: text(costCurrency),
    costMinor: [BIGINT, '900000'],
    maxCostMinor: [BIGINT, '950000'],
    priceTiyin: [BIGINT, '1500000'],
    discountTiyin: [BIGINT, '0'],
    status: text('PROCESSING'),
    createdAt: when,
    updatedAt: when,
  },
  Product: { id: text('prod1'), slug: text('some-product') },
  Sku: { id: text('sku1'), supplierSku: text('pubg/60') },
  Quote: { id: text('quote1'), costSnapshotId: text('cost1') },
  CostSnapshot: {
    id: text('cost1'),
    adapter: text('SIM_GAMES'),
    skuId: text('sku1'),
    supplierSku: text('pubg/60'),
  },
});

/** The order as the worker loads it over a role holding `quoteColumns` of "Quote". */
function loadAs(costCurrency: string, quoteColumns: readonly string[]) {
  const statements: string[] = [];
  const rows = tables(costCurrency);
  const queryRaw = ({ sql }: { readonly sql: string }) => {
    statements.push(sql);
    const named = [...sql.matchAll(/"public"\."(\w+)"\."(\w+)"/g)];
    const denied = named.some(([, t, c]) => t === 'Quote' && !quoteColumns.includes(c ?? ''));
    if (denied) return Promise.reject(new Error('42501 permission denied for table Quote'));
    const list = sql.slice(0, sql.indexOf(' FROM '));
    const selected = [...list.matchAll(/"public"\."(\w+)"\."(\w+)"/g)].map(([, table, column]) => ({
      name: column ?? '',
      cell: rows[table ?? '']?.[column ?? ''] ?? text(null),
    }));
    return Promise.resolve({
      columnNames: selected.map((c) => c.name),
      columnTypes: selected.map((c) => c.cell[0]),
      rows: [selected.map((c) => c.cell[1])],
    });
  };
  const driver = {
    provider: 'postgres',
    adapterName: 'fake-role',
    queryRaw,
    getConnectionInfo: () => ({ schemaName: 'public', supportsRelationJoins: false }),
    dispose: () => Promise.resolve(),
  };
  const adapter = {
    provider: 'postgres',
    adapterName: 'fake-role',
    connect: () => Promise.resolve(driver),
  } as unknown as NonNullable<ConstructorParameters<typeof PrismaClient>[0]['adapter']>;
  const client = new PrismaClient({ adapter });
  const load = new OrderStateRepository({ client } as unknown as PrismaService).load('order1');
  return { load, statements, close: () => client.$disconnect() };
}

it('no grant on "Quote" yet: a TON order loads and no statement names the table', async () => {
  const { load, statements, close } = loadAs('TON', []);
  await expect(load).resolves.toMatchObject({ id: 'order1', supplierCode: null });
  expect(statements.length).toBeGreaterThan(0);
  expect(statements.filter((sql) => sql.includes('"Quote"'))).toEqual([]);
  await close();
});

it('no grant yet: a USDT order is not loaded (fails closed, nothing is sent)', async () => {
  const { load, close } = loadAs('USDT', []);
  await expect(load).rejects.toThrow('permission denied');
  await close();
});

it('with the two granted columns a USDT order loads its priced code', async () => {
  const { load, close } = loadAs('USDT', ['id', 'costSnapshotId']);
  await expect(load).resolves.toMatchObject({
    supplierCode: { adapter: 'SIM_GAMES', priced: 'pubg/60', current: 'pubg/60' },
  });
  await close();
});
