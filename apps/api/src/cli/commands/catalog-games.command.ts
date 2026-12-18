import { MarkupBpsSchema } from '@repo/shared';
import { GAMES_LEFT_OUT, type GameProduct } from '../../modules/catalog/games/games-catalog';
import type { FormOutcome, GamesFormService } from '../../modules/catalog/games/games-form.service';
import type { GamesHelpService, HelpOutcome } from '../../modules/catalog/games/games-help.service';
import type {
  GameOutcome,
  GamePlan,
  GamesImportService,
} from '../../modules/catalog/games/games-import.service';
import type { CliIo } from '../cli-io';
import type { CliSession } from '../cli-session';
import {
  ACTOR_OPTIONS,
  ACTOR_USAGE,
  UsageError,
  actorOf,
  flag,
  parse,
  text,
  type Parsed,
} from './command';

export const CATALOG_GAMES_USAGE =
  'catalog-games [--dry-run]   shows what would be added, writes nothing\n' +
  `       catalog-games --apply --markup-bps <0-10000> ${ACTOR_USAGE}   (reason: 10-500 characters)\n` +
  '       --sim-route: also a SIM_GAMES route, only on a development database\n' +
  '       catalog-games --sync-form [--dry-run]   shows which switched-off games have another id form\n' +
  `       catalog-games --sync-form --apply ${ACTOR_USAGE}   (changes the id form only)\n` +
  '       catalog-games --sync-help [--dry-run]   shows which games have no "how to find your id" text\n' +
  `       catalog-games --sync-help --apply ${ACTOR_USAGE}   (fills empty help texts only)`;

export interface CatalogGamesContext {
  readonly io: CliIo;
  readonly session: CliSession;
  readonly service: Pick<GamesImportService, 'plan' | 'apply'>;
  readonly forms: Pick<GamesFormService, 'plan' | 'apply'>;
  readonly helps: Pick<GamesHelpService, 'plan' | 'apply'>;
  /** NODE_ENV=production; the entry has then checked that the database is a production one. */
  readonly production: boolean;
  /** Why this is not a development database (devToolDatabaseRefusal); null: it is one. */
  readonly devDatabaseRefusal: () => Promise<string | null>;
}

const OUTCOME_TEXT: Readonly<Record<GameOutcome, string>> = {
  ADD: 'add',
  EXISTS: 'skip (already in the catalog, not touched)',
  CODE_IN_USE: 'skip (another product already has one of its BuyPin codes)',
};
const FORM_TEXT: Readonly<Record<FormOutcome, string>> = {
  SYNC: 'change the id form',
  SAME: 'nothing to change',
  MISSING: 'skip (not in the catalog)',
  ACTIVE: 'skip (switched on: switch the product off first)',
  OTHER_FIELDS: 'skip (its form has other fields, not ours)',
};
const HELP_TEXT: Readonly<Record<HelpOutcome, string>> = {
  FILL: 'add the help text',
  SAME: 'nothing to change',
  KEPT: 'skip (it has a text of its own, not touched)',
  NONE: 'skip (no checked text yet: write one in the panel)',
  MISSING: 'skip (not in the catalog)',
};

const packCount = (game: GameProduct): number =>
  game.lists.reduce((sum, list) => sum + list.packs.length, 0);

/** Nothing is written without `--apply`; what is added is switched off. */
export async function catalogGames(ctx: CatalogGamesContext, argv: readonly string[]) {
  const p = parse(
    argv,
    {
      ...ACTOR_OPTIONS,
      apply: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
      'markup-bps': { type: 'string' },
      'sim-route': { type: 'boolean' },
      'sync-form': { type: 'boolean' },
      'sync-help': { type: 'boolean' },
    },
    0,
  );
  const apply = flag(p, 'apply');
  if (apply && flag(p, 'dry-run')) throw new UsageError('--apply and --dry-run exclude each other');
  const syncForm = flag(p, 'sync-form');
  const syncHelp = flag(p, 'sync-help');
  if (syncForm && syncHelp) throw new UsageError('--sync-form and --sync-help exclude each other');
  const work = syncForm ? syncForms : syncHelp ? syncHelps : addGames;
  await work(ctx, p, apply);
}

async function addGames(ctx: CatalogGamesContext, p: Parsed, apply: boolean): Promise<void> {
  const markupBps = markupOf(text(p, 'markup-bps'));
  // No default: changing it later takes one confirmed edit per package in the panel.
  if (apply && markupBps === null) throw new UsageError('--apply needs --markup-bps');
  const simRoute = flag(p, 'sim-route');
  if (simRoute) {
    const refusal = ctx.production ? 'never in production' : await ctx.devDatabaseRefusal();
    if (refusal !== null) throw new UsageError(`--sim-route: ${refusal}`);
  }
  if (!apply || markupBps === null) {
    const plan = await ctx.service.plan();
    print(ctx.io, plan);
    ctx.io.out(`dry run: ${countOf(plan)} would be added, all switched off; nothing was written`);
    return;
  }
  await assertMayWrite(ctx);
  const plan = await ctx.service.apply({ markupBps, simRoute }, actorOf(ctx, p));
  print(ctx.io, plan);
  ctx.io.out(`added: ${countOf(plan)}, all switched off (markup ${String(markupBps)} bps)`);
}

async function syncForms(ctx: CatalogGamesContext, p: Parsed, apply: boolean): Promise<void> {
  if (text(p, 'markup-bps') !== undefined || flag(p, 'sim-route')) {
    throw new UsageError('--sync-form changes the id form only: no --markup-bps, no --sim-route');
  }
  if (apply) await assertMayWrite(ctx);
  const plan = apply ? await ctx.forms.apply(actorOf(ctx, p)) : await ctx.forms.plan();
  for (const { game, outcome } of plan) ctx.io.out(`${game.slug}: ${FORM_TEXT[outcome]}`);
  const count = String(plan.filter(({ outcome }) => outcome === 'SYNC').length);
  ctx.io.out(
    apply
      ? `changed: the id form of ${count} product(s)`
      : `dry run: the id form of ${count} product(s) would change; nothing was written`,
  );
}

async function syncHelps(ctx: CatalogGamesContext, p: Parsed, apply: boolean): Promise<void> {
  if (text(p, 'markup-bps') !== undefined || flag(p, 'sim-route')) {
    throw new UsageError(
      '--sync-help fills empty help texts only: no --markup-bps, no --sim-route',
    );
  }
  if (apply) await assertMayWrite(ctx);
  const plan = apply ? await ctx.helps.apply(actorOf(ctx, p)) : await ctx.helps.plan();
  for (const { game, outcome } of plan) ctx.io.out(`${game.slug}: ${HELP_TEXT[outcome]}`);
  const count = String(plan.filter(({ outcome }) => outcome === 'FILL').length);
  ctx.io.out(
    apply
      ? `changed: the help text of ${count} product(s)`
      : `dry run: the help text of ${count} product(s) would be added; nothing was written`,
  );
}

/** Outside production only a marked development (or _test) database: never a live one by mistake. */
async function assertMayWrite(ctx: CatalogGamesContext): Promise<void> {
  if (ctx.production) return;
  const refusal = await ctx.devDatabaseRefusal();
  if (refusal !== null) throw new UsageError(`--apply without NODE_ENV=production: ${refusal}`);
}

function markupOf(value: string | undefined): number | null {
  if (value === undefined) return null;
  const bps = MarkupBpsSchema.safeParse(/^\d{1,5}$/.test(value) ? Number(value) : null);
  if (!bps.success) throw new UsageError('--markup-bps: a whole number from 0 to 10000');
  return bps.data;
}

function countOf(plan: readonly GamePlan[]): string {
  const added = plan.filter(({ outcome }) => outcome === 'ADD');
  const packs = added.reduce((sum, { game }) => sum + packCount(game), 0);
  return `${String(added.length)} product(s), ${String(packs)} package(s)`;
}

function print(io: CliIo, plan: readonly GamePlan[]): void {
  for (const { game, outcome } of plan) {
    io.out(`${game.slug}: ${OUTCOME_TEXT[outcome]}, ${String(packCount(game))} package(s)`);
    if (outcome !== 'ADD') continue;
    for (const list of game.lists) {
      io.out(`  ${list.key}: ${list.packs.map((pack) => String(pack.quantity)).join(', ')}`);
    }
    if (!game.idLengthKnown)
      io.out('  id form: any 1-32 digits, BuyPin checks the id; try a real id before selling');
    if (game.helpUz === null) io.out('  check before selling: no "how to find your id" text');
  }
  for (const { key, why } of GAMES_LEFT_OUT) io.out(`${key}: left out (${why})`);
}
