import { scrubSecretsInText } from '@repo/shared';
import { AppError } from '../common/exceptions/app-error';
import { terminalSafe, type CliIo } from './cli-io';
import { UsageError } from './commands/command';

/** 0 done, 1 refused or failed (nothing half-written: every command is one transaction), 2 usage. */
export type ExitCode = 0 | 1 | 2;

/**
 * Runs the work of one command. A refusal of a service (AppError) prints its code and details: the
 * field and the reason, never the value (a PAN, an amount). Any other error prints its name and a
 * scrubbed message; nothing is retried here.
 */
export async function runGuarded(
  usage: string,
  io: CliIo,
  work: () => Promise<void>,
): Promise<ExitCode> {
  try {
    await work();
    return 0;
  } catch (error) {
    if (error instanceof UsageError) {
      io.err(`usage error: ${error.message}`);
      io.err(`usage: ${usage}`);
      return 2;
    }
    if (error instanceof AppError) {
      io.err(
        `refused: ${error.code}${error.details === undefined ? '' : ` ${detailsText(error.details)}`}`,
      );
      return 1;
    }
    const name = error instanceof Error ? error.name : 'unknown';
    const message = error instanceof Error ? scrubSecretsInText(error.message) : '';
    // Audit I-4: an error text may carry database text; one safe line, like every other value.
    io.err(terminalSafe(`failed: ${name} ${message}`.trim()));
    return 1;
  }
}

/**
 * Closes the database after the work. By then the transaction has ended one way or the other, so a
 * failed close is a warning: reported as a failure, it would make the owner think nothing was written.
 */
export async function closeOrWarn(io: CliIo, close: () => Promise<void>): Promise<void> {
  try {
    await close();
  } catch (error) {
    const name = error instanceof Error ? error.name : 'unknown';
    io.err(
      terminalSafe(
        `warning: the database connection did not close cleanly (${name}); the result stands`,
      ),
    );
  }
}

function detailsText(details: Readonly<Record<string, unknown>>): string {
  return JSON.stringify(details, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
}
