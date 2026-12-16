import { ALL_SECRET_ENV_NAMES } from '@repo/shared';
import { buypinKeySource, type BuypinApiKey } from './buypin-env';
import { networkEnvRefusals, networkFlagRefusals } from './network-env';
import { SecretFileError, readSecretFile, type SecretFileReader } from './secret-file';

type Source = Readonly<Record<string, string | undefined>>;

/** The secret files a shell may point at; secrets held as text are compared by buypinKeySource. */
const COMPARED_FILES = ALL_SECRET_ENV_NAMES.filter(
  (name) => !name.startsWith('BUYPIN_') && name.endsWith('_FILE'),
);

/** The key is sent to BuyPin, so it may not be another secret copied into the wrong variable. */
function reuseProblems(key: BuypinApiKey, env: Source, read: SecretFileReader): string[] {
  const problems: string[] = [];
  for (const name of COMPARED_FILES) {
    const path = env[name];
    if (path === undefined) continue;
    try {
      if (key.sameText(read(path))) {
        problems.push(`the BuyPin key and ${name}: must be two different keys`);
      }
    } catch (error) {
      const reason = error instanceof SecretFileError ? error.message : 'cannot be read';
      problems.push(`${name}: ${reason} (needed to compare it with the BuyPin key)`);
    }
  }
  return problems;
}

/**
 * The key for `buypin:record` (D-108), by the worker's own rules, and nothing when the environment
 * could show it to someone else (a proxy, weakened TLS) or when it is the text of another worker
 * secret (the ton-witness-cli-env.ts pattern). Reasons name variables, never values or paths. Lives in config/ because it reads
 * the process environment.
 */
export function buypinRecordKey(
  execArgv: readonly string[],
  source: Source = process.env,
  readSecret?: SecretFileReader,
): { readonly key: BuypinApiKey | undefined; readonly problems: readonly string[] } {
  // An empty variable is an unset one, as in the worker's env (.env.example has them empty).
  const env = Object.fromEntries(
    Object.entries(source).filter(([, text]) => text !== undefined && text.trim() !== ''),
  );
  const refusals = [...networkEnvRefusals(env), ...networkFlagRefusals(env, execArgv)];
  if (refusals.length > 0) {
    return { key: undefined, problems: refusals.map((r) => `${r}: refused for buypin:record`) };
  }
  const production = env['NODE_ENV'] === 'production';
  const read = readSecret ?? ((path) => readSecretFile(path, process.platform, production));
  const { key, problems } = buypinKeySource(env, { production, read });
  if (key === undefined) return { key, problems };
  const reused = reuseProblems(key, env, read);
  return reused.length > 0 ? { key: undefined, problems: reused } : { key, problems };
}
