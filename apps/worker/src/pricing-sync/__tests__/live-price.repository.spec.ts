import { DERIVED_FX_SOURCE_PATTERN } from '@repo/shared';
import type { PrismaService } from '../../infra/prisma/prisma.service';
import { LivePriceRepository } from '../live-price.repository';

// B-I1: the derived-source shape comes from @repo/shared (one definition for the parser and the SQL).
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
