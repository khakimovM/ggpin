import { devDatabaseProblem, devRedisProblem } from '../dev-database-guard';

// A development worker never starts on the production database (an SSH tunnel, a copied URL).

const dev = (database = 'ggpin') => ({
  NODE_ENV: 'development' as const,
  DATABASE_URL: `postgresql://ggpin:ggpin@localhost:5433/${database}`,
});
const is = (name: string, marker: string | null) =>
  jest.fn(() => Promise.resolve({ name, marker }));

describe('devDatabaseProblem', () => {
  it('allows a database marked dev and the _test database of the URL', async () => {
    await expect(devDatabaseProblem(dev(), is('ggpin', 'dev'))).resolves.toBeNull();
    await expect(devDatabaseProblem(dev('ggpin_test'), is('ggpin_test', null))).resolves.toBeNull();
  });

  it('refuses an unmarked database, also one that only looks like a _test one in the URL', async () => {
    const problem = await devDatabaseProblem(dev(), is('ggpin', null));
    expect(problem).toContain('db:seed');
    expect(problem).not.toContain('postgresql://');
    await expect(devDatabaseProblem(dev('ggpin_test'), is('ggpin', null))).resolves.not.toBeNull();
  });

  it('refuses when the database cannot be asked', async () => {
    const down = () => Promise.reject(new Error('connect ECONNREFUSED'));
    await expect(devDatabaseProblem(dev(), down)).resolves.toContain('could not be checked');
  });

  it.each(['production', 'test'] as const)('%s: not asked at all (its own guards)', async (env) => {
    const read = is('ggpin', null);
    await expect(devDatabaseProblem({ ...dev(), NODE_ENV: env }, read)).resolves.toBeNull();
    expect(read).not.toHaveBeenCalled();
  });
});

describe('devRedisProblem', () => {
  const on = (REDIS_URL: string, NODE_ENV: 'development' | 'production' | 'test' = 'development') =>
    devRedisProblem({ NODE_ENV, REDIS_URL });

  it('allows a local Redis: no user, a password only, or `default`', () => {
    expect(on('redis://localhost:6379')).toBeNull();
    expect(on('redis://:local-pw@localhost:6379/1')).toBeNull();
    expect(on('redis://default:local-pw@localhost:6379')).toBeNull();
  });

  it('refuses a production user, whatever the host looks like, and never echoes the URL', () => {
    for (const user of ['worker', 'api', 'bankfeed', 'ops']) {
      const problem = on(`redis://${user}:prod-pw-secret@localhost:6379`);
      expect(problem).toContain('REDIS_URL');
      expect(problem).not.toContain('prod-pw-secret');
    }
  });

  it('production and test have their own guards', () => {
    expect(on('redis://worker:x@redis:6379', 'production')).toBeNull();
    expect(on('redis://worker:x@redis:6379', 'test')).toBeNull();
  });
});
