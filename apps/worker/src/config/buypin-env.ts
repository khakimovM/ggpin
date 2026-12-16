import { createHash, timingSafeEqual } from 'node:crypto';
import { inspect } from 'node:util';
import { ALL_SECRET_ENV_NAMES, placeholderReason } from '@repo/shared';
import { z } from 'zod';
import { SecretFileError, readSecretFile, type SecretFileReader } from './secret-file';

// The BuyPin game supplier (D-108, docs/suppliers/buypin.md). Fulfillment worker only: the api and
// the bankfeed role refuse every BUYPIN_* name (WORKER_ONLY_SECRETS, FULFILLMENT_ROLE_SECRETS).
//
// | BUYPIN_MODE   | dry run                     | real fulfillment                               |
// | off (default) | nothing read, no request    | the same                                       |
// | readonly      | the same as off             | balance, tariff and player checks; no prices   |
// | live          | refused at boot             | production only: readonly plus its live prices |
//
// BUYPIN_API_KEY_FILE is the Docker-secret file with the shop key (it spends our balance); the inline
// BUYPIN_API_KEY is for dev/test. The file is opened only when requests will really be made.

const MODES = ['off', 'readonly', 'live'] as const;

/** At most this much is added to a price; more is a typo, not a margin. */
const MAX_SURCHARGE_BPS = 5_000;

const KEY_CHARS = /^[\x21-\x7e]+$/;
const MIN_KEY_LENGTH = 16;
const MAX_KEY_LENGTH = 512;

const digest = (text: string): Buffer => createHash('sha256').update(text).digest();

/** The shop API key in the frozen config: prints and serializes as a placeholder. */
export class BuypinApiKey {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** For buypin-http.ts only: the X-API-Key header value of one request. */
  headerValueForBuypin(): string {
    return this.#value;
  }

  /** Constant-time: is this key the same text as `other` (trimmed)? */
  sameText(other: string): boolean {
    return timingSafeEqual(digest(this.#value), digest(other.trim()));
  }

  /** Does `text` hold this key anywhere (the recorder's last check before it writes a file)? */
  isInside(text: string): boolean {
    return text.includes(this.#value);
  }

  toJSON(): string {
    return '[redacted]';
  }

  toString(): string {
    return '[redacted]';
  }

  [inspect.custom](): string {
    return 'BuypinApiKey([redacted])';
  }
}

export interface BuypinConfig {
  readonly mode: 'readonly' | 'live';
  readonly key: BuypinApiKey;
  /** Added to every price, rounded up (D-108). Null only in readonly, which prices nothing. */
  readonly costSurchargeBps: number | null;
  /** Under this balance the supplier is DOWN. Null only in readonly: the balance is not judged. */
  readonly minBalanceMicroUsdt: bigint | null;
}

type Source = Readonly<Record<string, string | undefined>>;

/** The other keys this process has read; the one sent to BuyPin may be none of them. */
export interface OtherKeys {
  readonly wallet?: string | undefined;
  readonly fragment?: { sameAs(text: string): boolean } | undefined;
  readonly witness?: { sameText(text: string): boolean } | undefined;
}

export interface BuypinSourceOptions {
  readonly production: boolean;
  readonly dryRun: boolean;
  readonly others?: OtherKeys;
  readonly read?: SecretFileReader | undefined;
}

const SettingsSchema = z.object({
  BUYPIN_MODE: z.enum(MODES).default('off'),
  BUYPIN_COST_SURCHARGE_BPS: z
    .string()
    .regex(/^\d{1,4}$/, 'must be whole basis points written with digits only')
    .transform(Number)
    .refine((bps) => bps <= MAX_SURCHARGE_BPS, {
      message: `must be at most ${String(MAX_SURCHARGE_BPS)}`,
    })
    .optional(),
  BUYPIN_MIN_BALANCE_MICRO_USDT: z
    .string()
    .regex(/^[1-9]\d{0,14}$/, 'must be a positive integer written with digits only')
    .transform((text) => BigInt(text))
    .optional(),
});

function keyProblem(text: string): string | null {
  const placeholder = placeholderReason(text, null);
  if (placeholder !== null) return placeholder;
  if (!KEY_CHARS.test(text)) return 'holds a space or a character that is not printable ASCII';
  if (text.length < MIN_KEY_LENGTH || text.length > MAX_KEY_LENGTH) return 'has a wrong length';
  return null;
}

/** Every other secret the system knows, as a variable that holds its text (not a file path). */
const COMPARED_TEXTS = ALL_SECRET_ENV_NAMES.filter(
  (name) => !name.startsWith('BUYPIN_') && !name.endsWith('_FILE'),
);

/** The variables whose secret is this very key: a key copied into the wrong secret file. */
function reusedNames(key: BuypinApiKey, text: string, source: Source, others: OtherKeys): string[] {
  const same = (other: string | undefined): boolean => other !== undefined && key.sameText(other);
  const names = COMPARED_TEXTS.filter(
    (name) => same(source[name]) || (name === 'WALLET_ENC_KEY' && same(others.wallet)),
  );
  if (others.fragment?.sameAs(text) === true) names.push('FRAGMENT_SESSION_ENC_KEY');
  if (others.witness?.sameText(text) === true) names.push('TON_WITNESS_API_KEY_FILE');
  return names;
}

/** Reads and checks the key; the same rules for the worker and the recorder CLI. Never its value. */
export function buypinKeySource(
  source: Source,
  { production, others = {}, read }: Omit<BuypinSourceOptions, 'dryRun'>,
): { readonly key: BuypinApiKey | undefined; readonly problems: readonly string[] } {
  const inline = source['BUYPIN_API_KEY'];
  const file = source['BUYPIN_API_KEY_FILE'];
  const fail = (...problems: string[]) => ({ key: undefined, problems });
  if (inline !== undefined && file !== undefined) {
    return fail('BUYPIN_API_KEY and BUYPIN_API_KEY_FILE: set only one of them');
  }
  if (production && inline !== undefined) {
    return fail(
      'BUYPIN_API_KEY: an inline key is refused in production; use BUYPIN_API_KEY_FILE (a Docker secret)',
    );
  }
  let text = inline?.trim();
  if (file !== undefined) {
    try {
      const reader = read ?? ((path) => readSecretFile(path, process.platform, production));
      text = reader(file);
    } catch (error) {
      const reason = error instanceof SecretFileError ? error.message : 'cannot be read';
      return fail(`BUYPIN_API_KEY_FILE: ${reason}`);
    }
  }
  if (text === undefined) {
    return fail('BUYPIN_API_KEY_FILE: is required (or BUYPIN_API_KEY outside production)');
  }
  const name = file === undefined ? 'BUYPIN_API_KEY' : 'BUYPIN_API_KEY_FILE';
  const problem = keyProblem(text);
  if (problem !== null) return fail(`${name}: the key ${problem}`);
  const key = new BuypinApiKey(text);
  const reused = reusedNames(key, text, source, others);
  if (reused.length > 0) {
    return fail(...reused.map((other) => `${name} and ${other}: must be two different keys`));
  }
  return { key, problems: [] };
}

/** The BuyPin settings of a fulfillment worker; undefined = the module makes no request at all. */
export function buypinSource(
  source: Source,
  options: BuypinSourceOptions,
): { readonly buypin: BuypinConfig | undefined; readonly problems: readonly string[] } {
  const { production, dryRun } = options;
  const refuse = (...problems: string[]) => ({ buypin: undefined, problems });
  const parsed = SettingsSchema.safeParse(source);
  if (!parsed.success) {
    return refuse(...parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`));
  }
  const settings = parsed.data;
  const mode = settings.BUYPIN_MODE;
  const surcharge = settings.BUYPIN_COST_SURCHARGE_BPS;
  const minBalance = settings.BUYPIN_MIN_BALANCE_MICRO_USDT;
  // An inline key in production is refused in every mode (no file is opened for it).
  if (production && source['BUYPIN_API_KEY'] !== undefined) {
    return refuse(...buypinKeySource(source, options).problems);
  }
  if (mode === 'live' && (dryRun || !production)) {
    return refuse('BUYPIN_MODE: live is for production with the fulfillment dry run off only');
  }
  if (mode === 'off' || dryRun) return refuse();
  const problems: string[] = [];
  if (mode === 'live' && surcharge === undefined) {
    problems.push('BUYPIN_COST_SURCHARGE_BPS: is required with BUYPIN_MODE=live');
  }
  if (mode === 'live' && minBalance === undefined) {
    problems.push('BUYPIN_MIN_BALANCE_MICRO_USDT: is required with BUYPIN_MODE=live');
  }
  const { key, problems: keyProblems } = buypinKeySource(source, options);
  problems.push(...keyProblems);
  if (key === undefined || problems.length > 0) return refuse(...problems);
  const buypin: BuypinConfig = Object.freeze({
    mode,
    key,
    costSurchargeBps: surcharge ?? null,
    minBalanceMicroUsdt: minBalance ?? null,
  });
  return { buypin, problems: [] };
}

/** After the boot read (D-52 D3): the key and its file path leave the process environment. */
export function forgetBuypinKey(env: NodeJS.ProcessEnv): void {
  delete env['BUYPIN_API_KEY'];
  delete env['BUYPIN_API_KEY_FILE'];
}
