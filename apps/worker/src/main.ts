import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger as PinoLogger } from 'nestjs-pino';
import { scrubSecretsInText, type QueueName } from '@repo/shared';
import { devDatabaseProblem, devRedisProblem } from './config/dev-database-guard';
import { EnvValidationError, loadProcessEnv, type Env } from './config/env';
import { supplierLimitWarnings } from './config/supplier-env';
import { WorkerModule } from './worker.module';
import { workerStartedLine } from './worker-role-modules';
import { REGISTERED_QUEUES } from './infra/queue/registered-queues';

// Misconfiguration must stop the process with a readable reason, not a stack trace.
function loadEnvOrExit(): Env {
  try {
    return loadProcessEnv();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

async function bootstrap(): Promise<void> {
  const env = loadEnvOrExit();
  // Before any consumer exists: a development worker never touches a database not marked as dev, nor
  // the production Redis.
  const problem = devRedisProblem(env) ?? (await devDatabaseProblem(env));
  if (problem !== null) {
    process.stderr.write(`refusing to start: ${problem}\n`);
    process.exit(1);
  }
  // Application context only: the worker never opens an HTTP port (docs/02-ARCHITECTURE.md).
  const app = await NestFactory.createApplicationContext(WorkerModule.register(env), {
    // Buffer until the Pino logger is installed, so boot logs are structured and redacted too.
    bufferLogs: true,
  });
  app.useLogger(app.get(PinoLogger));
  app.enableShutdownHooks();

  // No keep-alive timer: the BullMQ Redis connections and the heartbeat interval keep the
  // event loop busy; enableShutdownHooks closes them (and so lets the process exit) on
  // SIGINT/SIGTERM.
  // The count is what QueueModule.forRole really registered for this role.
  const registered = app.get<readonly QueueName[]>(REGISTERED_QUEUES);
  const logger = new Logger('Worker');
  logger.log(workerStartedLine(env, registered.length));
  for (const warning of supplierLimitWarnings(env)) logger.warn(warning);
}

// Node prints an unhandled rejection with util.inspect, nested properties included (a client
// error's request payload, a URL with a key). Only the scrubbed stack text is written.
bootstrap().catch((error: unknown) => {
  const text =
    error instanceof Error
      ? (error.stack ?? `${error.name}: ${error.message}`)
      : 'non-Error thrown';
  process.stderr.write(`boot failed: ${scrubSecretsInText(text)}\n`);
  process.exit(1);
});
