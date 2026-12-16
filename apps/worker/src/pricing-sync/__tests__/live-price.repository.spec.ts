import { DERIVED_FX_SOURCE_PATTERN } from '@repo/shared';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { LivePriceRepository } from '../live-price.repository';

// B-I1: the derived-source shape comes from @repo/shared (one definition for the parser and the SQL).
describe('LivePriceRepository: previous cost', () => {
  it('with a supplier code only rows of that code count; without one the code is not asked', async () => {
    const findFirst = jest.fn((_args: { where: object }) => Promise.resolve(null));
    const prisma = { client: { costSnapshot: { findFirst } } } as unknown as PrismaService;
    const repo = new LivePriceRepository(prisma);
    const now = new Date('2026-12-16T00:00:00.000Z');
    await repo.previousCost('p1', 's1', 'live:buypin', now, now, 'oxide/p1');
    await repo.previousCost('p1', 's1', 'live:buypin', now, now);
    const [withCode, without] = findFirst.mock.calls.map(([{ where }]) => where);
    expect(withCode).toHaveProperty('supplierSku', 'oxide/p1');
    expect(without).not.toHaveProperty('supplierSku');
  });
});

describe('LivePriceRepository: derived source pattern', () => {
  it('binds the shared DERIVED_FX_SOURCE_PATTERN into the derived query', async () => {
    const bound: unknown[][] = [];
    const prisma = {
      client: {
        $queryRaw: (_strings: TemplateStringsArray, ...values: unknown[]) => {
          bound.push(values);
          return Promise.resolve([]);
        },
      },
    } as unknown as PrismaService;
    const repo = new LivePriceRepository(prisma);
    const now = new Date('2026-12-10T00:00:00.000Z');
    await expect(repo.derived('live', now, now)).resolves.toEqual([]);
    expect(bound).toHaveLength(1);
    expect(bound[0]).toContain(DERIVED_FX_SOURCE_PATTERN);
  });
});
