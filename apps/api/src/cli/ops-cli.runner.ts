import type { INestApplicationContext } from '@nestjs/common';
import type { CliIo } from './cli-io';
import type { CliSession } from './cli-session';
import { ADMIN_COMMANDS } from './commands/admin.commands';
import { CARD_COMMANDS } from './commands/card.commands';
import { FX_COMMANDS } from './commands/fx.commands';
import { ORDER_COMMANDS } from './commands/order.commands';
import type { CliCommand } from './commands/command';
import { REVIEW_COMMANDS } from './commands/review.commands';
import { STATS_COMMANDS } from './commands/stats.commands';
import { WALLET_COMMANDS } from './commands/wallet.commands';
import { runGuarded, type ExitCode } from './run-guarded';

export const OPS_COMMANDS: readonly CliCommand[] = [
  ...REVIEW_COMMANDS,
  ...CARD_COMMANDS,
  ...WALLET_COMMANDS,
  ...ADMIN_COMMANDS,
  ...ORDER_COMMANDS,
  ...FX_COMMANDS,
  ...STATS_COMMANDS,
];

const HELP_HEADER = [
  'ggpin owner CLI (internal). Runs on the server with the API environment; no HTTP.',
  'Every changing command needs --reason and --operator and writes one AuditLog row',
  "(actorType CLI) in the same transaction as the change. Money is given in so'm.",
  '',
  'usage: node --env-file-if-exists=.env dist/cli/ops-cli.js <command> [arguments]',
  '       (or npm --logs-max=0 run -s ops -- <command> ...)   help <command> for details',
  'Above the confirmation threshold the amount is re-typed and the owner types a one-time',
  "code the bot sends to the owner's Telegram (D-46).",
  '',
];

export function helpText(): string[] {
  const width = Math.max(...OPS_COMMANDS.map((c) => c.name.length));
  return [...HELP_HEADER, ...OPS_COMMANDS.map((c) => `  ${c.name.padEnd(width)}  ${c.summary}`)];
}

/** Names the command before the app boots, so `help` and typos need no database. */
export function findCommand(name: string | undefined): CliCommand | undefined {
  return OPS_COMMANDS.find((c) => c.name === name);
}

/** Runs one command; how it ends and what it prints on a refusal: runGuarded. */
export function runCommand(
  command: CliCommand,
  argv: readonly string[],
  app: INestApplicationContext,
  io: CliIo,
  session: CliSession,
): Promise<ExitCode> {
  return runGuarded(command.usage, io, () => command.run({ app, io, session }, argv));
}
