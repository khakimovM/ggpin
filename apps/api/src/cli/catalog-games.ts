import {
  assertProductionDatabase,
  createPrismaClient,
  devToolDatabaseRefusal,
  readDatabaseIdentity,
} from '@repo/db';
import { catalogGamesEnv } from '../config/catalog-games-env';
import { cliSessionEnv } from '../config/cli-session-env';
import { API_SESSION_TIMEOUTS } from '../infra/prisma/api-session-timeouts';
import { GamesFormService } from '../modules/catalog/games/games-form.service';
import { GamesHelpService } from '../modules/catalog/games/games-help.service';
import { GamesImportRepository } from '../modules/catalog/games/games-import.repository';
import { GamesImportService } from '../modules/catalog/games/games-import.service';
import { processIo } from './cli-io';
import { sessionOf } from './cli-session';
import { CATALOG_GAMES_USAGE, catalogGames } from './commands/catalog-games.command';
import { closeOrWarn, runGuarded, type ExitCode } from './run-guarded';

/**
 * `node dist/cli/catalog-games.js`: adds the BuyPin games to the catalog, switched off (D-108).
 * An entry of its own, not an `ops-cli` command: in production it runs in a one-shot container with
 * the table owner's DATABASE_URL and no other setting (docs/03 «Seed» has the command).
 */
async function main(argv: readonly string[]): Promise<ExitCode> {
  const io = processIo();
  if (argv.includes('--help')) {
    io.out(CATALOG_GAMES_USAGE);
    return 0;
  }
  return runGuarded(CATALOG_GAMES_USAGE, io, async () => {
    const { databaseUrl, production } = catalogGamesEnv();
    const db = createPrismaClient(databaseUrl, API_SESSION_TIMEOUTS);
    const repository = new GamesImportRepository(db);
    try {
      if (production) await assertProductionDatabase(db);
      await catalogGames(
        {
          io,
          session: sessionOf(cliSessionEnv()),
          service: new GamesImportService(repository),
          forms: new GamesFormService(repository),
          helps: new GamesHelpService(repository),
          production,
          devDatabaseRefusal: async () =>
            devToolDatabaseRefusal(
              await readDatabaseIdentity(db),
              decodeURIComponent(new URL(databaseUrl).pathname.slice(1)),
            ),
        },
        argv,
      );
    } finally {
      await closeOrWarn(io, () => db.$disconnect());
    }
  });
}

void main(process.argv.slice(2)).then((code) => {
  process.exitCode = code;
});
