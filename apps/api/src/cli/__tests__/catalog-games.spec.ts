import { catalogGamesEnv } from '../../config/catalog-games-env';
import { GAME_PRODUCTS } from '../../modules/catalog/games/games-catalog';
import type { FormPlan } from '../../modules/catalog/games/games-form.service';
import type { HelpPlan } from '../../modules/catalog/games/games-help.service';
import type { GamePlan } from '../../modules/catalog/games/games-import.service';
import { catalogGames } from '../commands/catalog-games.command';
import { closeOrWarn, runGuarded } from '../run-guarded';
import { scriptedIo } from './scripted-io';

const PLAN: readonly GamePlan[] = GAME_PRODUCTS.map((game, index) => ({
  game,
  outcome: index === 0 ? 'EXISTS' : 'ADD',
}));
const FORMS: readonly FormPlan[] = GAME_PRODUCTS.map((game, index) => ({
  game,
  outcome: (['SYNC', 'ACTIVE', 'MISSING', 'OTHER_FIELDS'] as const)[index] ?? 'SAME',
}));
const HELPS: readonly HelpPlan[] = GAME_PRODUCTS.map((game, index) => ({
  game,
  outcome: (['FILL', 'KEPT', 'NONE', 'MISSING'] as const)[index] ?? 'SAME',
}));
const MARKUP = ['--markup-bps', '1000'];
const NOT_DEV = 'not a development database';
const WHO = ['--reason', 'games of D-108', '--operator', 'aziz'];

async function run(
  argv: readonly string[],
  { production = false, refusal = null as string | null } = {},
) {
  const terminal = scriptedIo();
  const service = {
    plan: jest.fn(() => Promise.resolve(PLAN)),
    apply: jest.fn(() => Promise.resolve(PLAN)),
  };
  const forms = {
    plan: jest.fn(() => Promise.resolve(FORMS)),
    apply: jest.fn(() => Promise.resolve(FORMS)),
  };
  const helps = {
    plan: jest.fn(() => Promise.resolve(HELPS)),
    apply: jest.fn(() => Promise.resolve(HELPS)),
  };
  const code = await runGuarded('usage text', terminal.io, () =>
    catalogGames(
      {
        io: terminal.io,
        session: { sshIp: '203.0.113.9', osUser: null },
        service,
        forms,
        helps,
        production,
        devDatabaseRefusal: () => Promise.resolve(refusal),
      },
      argv,
    ),
  );
  return {
    code,
    service,
    forms,
    helps,
    out: terminal.out.join('\n'),
    err: terminal.err.join('\n'),
  };
}

describe('catalog-games', () => {
  it.each([[[]], [['--dry-run']], [['--markup-bps', '1500']]])(
    'without --apply (%j) it only shows the plan',
    async (argv) => {
      const { code, service, out } = await run(argv);
      expect(code).toBe(0);
      expect(service.apply).not.toHaveBeenCalled();
      expect(out).toContain('pubg-mobile: skip (already in the catalog, not touched)');
      expect(out).toContain('dry run: 8 product(s), 64 package(s) would be added');
      expect(out).toContain('oxide: left out');
      expect(out).toContain('BuyPin checks the id; try a real id before selling');
    },
  );

  it('--apply passes who, why, the SSH address and the markup', async () => {
    const { code, service, out } = await run(['--apply', '--markup-bps', '1500', ...WHO]);
    expect(code).toBe(0);
    expect(service.apply).toHaveBeenCalledWith(
      { markupBps: 1_500, simRoute: false },
      {
        reason: 'games of D-108',
        actor: { operator: 'aziz', ip: '203.0.113.9', osUser: null },
      },
    );
    expect(out).toContain('added: 8 product(s), 64 package(s), all switched off');
  });

  it.each([
    [['--apply', ...MARKUP]],
    [['--apply', ...WHO]],
    [['--apply', '--dry-run', ...MARKUP, ...WHO]],
    [['--apply', ...MARKUP, '--reason', 'games of D-108']],
    [['--sync-form', '--apply']],
    [['--sync-form', '--apply', ...MARKUP, ...WHO]],
    [['--sync-form', '--sim-route']],
    [['--sync-help', '--apply']],
    [['--sync-help', '--apply', ...MARKUP, ...WHO]],
    [['--sync-help', '--sim-route']],
    [['--sync-help', '--sync-form']],
    [['--sync-help', '--apply', '--dry-run', ...WHO]],
    [['--markup-bps', '10001']],
    [['--markup-bps', '1.5']],
    [['--aply']],
    [['extra']],
  ])('%j is a usage error and writes nothing', async (argv) => {
    const { code, service, forms, helps } = await run(argv);
    expect(code).toBe(2);
    expect(service.apply).not.toHaveBeenCalled();
    expect(forms.apply).not.toHaveBeenCalled();
    expect(helps.apply).not.toHaveBeenCalled();
  });

  it('--apply without a markup says which option is missing', async () => {
    expect((await run(['--apply', ...WHO])).err).toContain('--apply needs --markup-bps');
  });

  it.each([
    [['--apply', ...MARKUP, ...WHO]],
    [['--sync-form', '--apply', ...WHO]],
    [['--sync-help', '--apply', ...WHO]],
  ])('%j outside production writes only to a development database', async (argv) => {
    const calls = ({ service, forms, helps }: Awaited<ReturnType<typeof run>>) =>
      service.apply.mock.calls.length +
      forms.apply.mock.calls.length +
      helps.apply.mock.calls.length;
    const refused = await run(argv, { refusal: NOT_DEV });
    expect([refused.code, calls(refused)]).toEqual([2, 0]);
    expect(refused.err).toContain(NOT_DEV);
    // In production the entry has checked the database itself (assertProductionDatabase).
    const live = await run(argv, { production: true, refusal: NOT_DEV });
    expect([live.code, calls(live)]).toEqual([0, 1]);
  });

  it('the dry run needs no development database', async () => {
    expect((await run([], { refusal: NOT_DEV })).code).toBe(0);
    expect((await run(['--sync-form'], { refusal: NOT_DEV })).code).toBe(0);
    expect((await run(['--sync-help'], { refusal: NOT_DEV })).code).toBe(0);
  });

  it('--sync-form shows what would change; only --apply changes it', async () => {
    const dry = await run(['--sync-form']);
    expect([dry.code, dry.forms.apply.mock.calls.length]).toEqual([0, 0]);
    expect(dry.out).toContain('pubg-mobile: change the id form');
    expect(dry.out).toContain('mobile-legends: skip (switched on');
    expect(dry.out).toContain('dry run: the id form of 1 product(s) would change');
    const done = await run(['--sync-form', '--apply', ...WHO]);
    expect(done.forms.apply).toHaveBeenCalledWith({
      reason: 'games of D-108',
      actor: { operator: 'aziz', ip: '203.0.113.9', osUser: null },
    });
    expect(done.service.apply).not.toHaveBeenCalled();
    expect(done.out).toContain('changed: the id form of 1 product(s)');
  });

  it('--sync-help shows which texts would be added; only --apply adds them', async () => {
    const dry = await run(['--sync-help']);
    expect([dry.code, dry.helps.apply.mock.calls.length]).toEqual([0, 0]);
    expect(dry.out).toContain('pubg-mobile: add the help text');
    expect(dry.out).toContain('mobile-legends: skip (it has a text of its own, not touched)');
    expect(dry.out).toContain('free-fire: skip (no checked text yet: write one in the panel)');
    expect(dry.out).toContain('dry run: the help text of 1 product(s) would be added');
    const done = await run(['--sync-help', '--apply', ...WHO]);
    expect(done.helps.apply).toHaveBeenCalledWith({
      reason: 'games of D-108',
      actor: { operator: 'aziz', ip: '203.0.113.9', osUser: null },
    });
    expect([done.service.apply.mock.calls.length, done.forms.apply.mock.calls.length]).toEqual([
      0, 0,
    ]);
    expect(done.out).toContain('changed: the help text of 1 product(s)');
  });

  it('a failed close after the work is a warning, not a failure', async () => {
    const { io, err } = scriptedIo();
    const code = await runGuarded('usage text', io, async () => {
      try {
        await Promise.resolve();
      } finally {
        await closeOrWarn(io, () => Promise.reject(new TypeError('secret-host is gone')));
      }
    });
    expect(code).toBe(0);
    expect(err).toEqual([
      'warning: the database connection did not close cleanly (TypeError); the result stands',
    ]);
  });

  it('--sim-route is refused in production and where the database is not a development one', async () => {
    const argv = ['--apply', '--sim-route', ...MARKUP, ...WHO];
    for (const where of [{ production: true }, { refusal: NOT_DEV }]) {
      const refused = await run(argv, where);
      expect([refused.code, refused.service.apply.mock.calls.length]).toEqual([2, 0]);
      expect(refused.err).toContain('--sim-route: ');
    }
    const allowed = await run(argv);
    expect(allowed.service.apply).toHaveBeenCalledWith(
      { markupBps: 1_000, simRoute: true },
      expect.anything(),
    );
  });

  it('reads DATABASE_URL alone and never prints it', () => {
    const url = 'postgresql://ggpin_owner:secret@postgres:5432/ggpin';
    expect(catalogGamesEnv({ DATABASE_URL: url, NODE_ENV: 'production' })).toEqual({
      databaseUrl: url,
      production: true,
    });
    for (const DATABASE_URL of [undefined, '', 'redis://ggpin@x', `${url}?statement_timeout=0`]) {
      expect(() => catalogGamesEnv({ DATABASE_URL })).toThrow(/DATABASE_URL/);
      expect(() => catalogGamesEnv({ DATABASE_URL })).not.toThrow(/ggpin|secret/);
    }
  });
});
