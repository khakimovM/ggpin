import { randomUUID } from 'node:crypto';
import { nextTestTelegramId } from '../../../config/__tests__/test-telegram-id';
import { useAdminE2e } from './admin-e2e.harness';

const USERS = '/api/v1/admin/users';

type Row = Record<string, unknown>;

// p9 S10a (CR #4): the admin @username search is lower(username) = lower($1), an exact match in
// any case. `_` and `%` in the name are plain characters, never LIKE wildcards.
describe('admin read: users @username search (real app)', () => {
  const t = useAdminE2e();
  const tag = randomUUID().replaceAll('-', '').slice(0, 10);
  const names = { underscore: `ua${tag}_x`, letter: `ua${tag}Ax`, mixed: `Ua${tag}Mix` };
  const ids: Record<keyof typeof names, string> = { underscore: '', letter: '', mixed: '' };
  let owner = '';

  beforeAll(async () => {
    owner = (await t.login(await t.newAdmin('OWNER'))).cookie;
    for (const key of Object.keys(names) as (keyof typeof names)[]) {
      const user = await t.db().user.create({
        data: {
          telegramId: BigInt(nextTestTelegramId()),
          username: names[key],
          referralCode: `ua${randomUUID().slice(0, 12)}`,
        },
        select: { id: true },
      });
      ids[key] = user.id;
    }
  });

  afterAll(async () => {
    await t.db().user.deleteMany({ where: { id: { in: Object.values(ids) } } });
  });

  const search = async (q: string): Promise<string[]> => {
    const res = await t.request(
      'GET',
      `${USERS}?q=${encodeURIComponent(q)}`,
      t.spa({ cookie: owner }),
    );
    expect(res.statusCode).toBe(200);
    return res.json<{ data: Row[] }>().data.map((row) => String(row['id']));
  };

  it('`_` is a plain character: @…_x finds only …_x, never …Ax', async () => {
    expect(await search(`@${names.underscore}`)).toEqual([ids.underscore]);
    expect(await search(names.underscore)).toEqual([ids.underscore]);
    expect(await search(`@${names.letter}`)).toEqual([ids.letter]);
  });

  it('`%` is a plain character: a name with % matches nobody', async () => {
    expect(await search(`@ua${tag}%`)).toEqual([]);
    expect(await search(`@ua${tag}_%`)).toEqual([]);
  });

  it('any case matches; a prefix does not', async () => {
    expect(await search(`@${names.mixed.toUpperCase()}`)).toEqual([ids.mixed]);
    expect(await search(`@${names.mixed.toLowerCase()}`)).toEqual([ids.mixed]);
    expect(await search(`@ua${tag}`)).toEqual([]);
  });
});
