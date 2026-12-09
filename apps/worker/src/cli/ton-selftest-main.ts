import { selftestRefusal, type SelftestConfig } from '../ton/ton-selftest-flow';
import type { PathPolicy } from './local-paths';
import { SelftestUsageError, parseSelftestArgs } from './ton-selftest-args';
import { StagingRefusal, prepareStagingDir, type StagingDir } from './ton-selftest-staging';

// What `ton:selftest` decides before anything is opened (plan S5 CLI, S12 Q-15): the arguments,
// the network (testnet only: mainnet, a dry run and production exit 2) and, with --record, the
// staging folder. Only then does `run` build the wallet, the gateway and the database client.
// Exit codes: 0 passed, 1 a step failed, 2 refused or broken (nothing was signed).

export const SELFTEST_REFUSED_EXIT = 2;

export interface SelftestCliPorts<E extends SelftestConfig> {
  readonly loadEnv: () => E;
  /** The run itself; `staging` is null without --record. */
  readonly run: (env: E, staging: StagingDir | null) => Promise<number>;
  readonly err: (line: string) => void;
  readonly home: string;
  readonly now: Date;
  readonly staging: PathPolicy;
}

export async function tonSelftestMain<E extends SelftestConfig>(
  argv: readonly string[],
  ports: SelftestCliPorts<E>,
): Promise<number> {
  let stagingDir: string | null;
  try {
    stagingDir = parseSelftestArgs(argv, { home: ports.home, now: ports.now }).stagingDir;
  } catch (error) {
    if (!(error instanceof SelftestUsageError)) throw error;
    ports.err(error.message);
    return SELFTEST_REFUSED_EXIT;
  }
  const env = ports.loadEnv();
  const refusal = selftestRefusal(env);
  if (refusal !== null) {
    ports.err(refusal);
    return SELFTEST_REFUSED_EXIT;
  }
  let staging: StagingDir | null = null;
  if (stagingDir !== null) {
    try {
      staging = await prepareStagingDir(stagingDir, ports.staging);
    } catch (error) {
      if (!(error instanceof StagingRefusal)) throw error;
      ports.err(error.message);
      return SELFTEST_REFUSED_EXIT;
    }
  }
  return ports.run(env, staging);
}
