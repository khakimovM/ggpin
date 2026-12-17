import { TOPUP_DEFAULTS, parseOwnerAlertChatIds, testModeOutsideJestProblem } from '@repo/shared';
import { z } from 'zod';
import { adminOriginProblems } from './admin-origin-env';
import { adminWriteEnvShape } from './admin-write-env';
import { betaEnvProblems, betaEnvShape } from './beta-env';
import { broadcastEnvShape } from './broadcast-env';
import { checkoutLimitProblems, checkoutLimitShape } from './checkout-limit-env';
import { databaseUrlProblems } from './db-url-env';
import {
  duplicateSecretProblems,
  placeholderSecretProblems,
  productionSecretProblems,
  telegramModeProblems,
  withoutBlanks,
  workerSecretProblems,
} from './env-security';
import { topupEnvProblems, topupTuningProblems, topupTuningShape } from './topup-env';
import { tonWalletEnvShape } from './hot-wallet-env';
import { telegramIdList } from './telegram-id-list';
import { parseTrustedProxies } from './trust-proxy';
import { voucherKeySource, type VoucherKeyConfig } from './voucher-key-env';
import { watchdogShape } from './watchdog-env';

// Strict booleans: "yes", "1", "TRUE" are errors, not silently false.
const bool = (fallback: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(fallback)
    .transform((v) => v === 'true');

// Money and limits: BigInt minor units from digit strings (Number loses precision above 2^53).
const bigintString = (fallback: string) =>
  z
    .string()
    .regex(/^\d+$/, 'must be a non-negative integer written with digits only')
    .default(fallback)
    .transform((v) => BigInt(v));

// Reverse proxies (IPs/CIDRs) that may set X-Forwarded-For; empty = none (why: trust-proxy.ts).
const trustedProxies = z
  .string()
  .default('')
  .transform((value, ctx): readonly string[] => {
    const parsed = parseTrustedProxies(value);
    if (parsed.ok) return parsed.entries;
    ctx.addIssue({ code: 'custom', message: parsed.problem });
    return z.NEVER;
  });

const httpUrl = z.url({ protocol: /^https?$/ });

const BOT_TOKEN_FORMAT = /^\d{6,12}:[A-Za-z0-9_-]{30,}$/;
// Telegram's setWebhook secret_token allows exactly these characters, 1-256 long; we demand 32+.
const WEBHOOK_SECRET_FORMAT = /^[A-Za-z0-9_-]{32,256}$/;

// Origins feed the CORS allowlist, so "https://x.uz/" and "https://x.uz" normalise to one form.
const httpOrigin = httpUrl.transform((v) => new URL(v).origin);

const EnvSchema = z
  .object({
    // No default: a forgotten NODE_ENV must not silently become "development" (insecure cookies,
    // relaxed checks). apps/api/.env.example sets it; Jest sets "test".
    NODE_ENV: z.enum(['development', 'test', 'production']),
    BRAND_NAME: z.string().min(1).optional(),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    WEB_URL: httpOrigin,
    ADMIN_URL: httpOrigin,
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    TRUST_PROXY: trustedProxies,
    // Swagger is off unless explicitly enabled; NODE_ENV=production refuses "true" (checked below).
    SWAGGER_ENABLED: bool('false'),

    // ---- Auth and bot (phase 2): required, the API refuses to boot without them. ----
    // Strength in production and pairwise difference are checked in loadEnv (env-security.ts),
    // where the messages can name variables without echoing values.
    JWT_ACCESS_SECRET: z.string(),
    JWT_REFRESH_SECRET: z.string(),
    TG_SESSION_SECRET: z.string(),
    // Peppers the HMAC of one-time login codes: a 6-digit code is brute-forceable offline
    // without a server-side secret.
    OTP_PEPPER: z.string(),
    // Capped at 24 h (60-security.md): a longer window would let a leaked initData log in for days.
    TG_INITDATA_MAX_AGE_SEC: z.coerce.number().int().positive().max(86400).default(86400),
    // Always required, even with TELEGRAM_BOT_MODE=off: Mini App initData is verified with an
    // HMAC keyed by the bot token.
    TELEGRAM_BOT_TOKEN: z
      .string()
      .regex(BOT_TOKEN_FORMAT, 'must look like "<bot id>:<secret>" as issued by BotFather'),
    TELEGRAM_BOT_USERNAME: z
      .string()
      .regex(/^[A-Za-z0-9_]{5,32}$/, 'must be a Telegram bot username without "@" (5-32 chars)')
      .regex(/bot$/i, 'must end in "bot" (Telegram rule for bot usernames)'),
    // off: updates are not processed (API-only dev, tests); polling: long polling for dev;
    // webhook: Telegram pushes updates (mandatory in production, see telegramModeProblems).
    TELEGRAM_BOT_MODE: z.enum(['off', 'polling', 'webhook']).default('off'),
    TELEGRAM_WEBHOOK_URL: httpUrl.optional(),
    TELEGRAM_WEBHOOK_SECRET: z
      .string()
      .regex(
        WEBHOOK_SECRET_FORMAT,
        'must be 32-256 chars of A-Z a-z 0-9 _ - (Telegram secret_token)',
      )
      .optional(),
    MINI_APP_URL: httpUrl.optional(),
    // Optional "News" button in the bot; hidden when unset.
    TELEGRAM_NEWS_CHANNEL_URL: z.url({ protocol: /^https$/, hostname: /^t\.me$/ }).optional(),

    // ---- Optional now; the named phase makes them required (and checks them at boot). ----
    // Chats that receive operational alerts (low TON balance, NEEDS_REVIEW orders, bank-feed
    // events); required in production since phase 4 (checked below). A comma-separated list of 1-5
    // user ids (D-53, the partners): every alert goes to each, the FIRST is the primary (the owner's
    // one-time code goes only there). Kept as the normalised string (deduped, order kept); read it
    // with ownerAlertChatIds(). Alerts travel through tg-outbox, which writes to user chats only
    // (positive ids), so a group or channel id (negative) is refused here instead of failing
    // silently when it matters.
    OWNER_ALERT_CHAT_ID: z
      .string()
      .transform((value, ctx) => {
        const parsed = parseOwnerAlertChatIds(value);
        if (parsed.ok) return parsed.ids.join(',');
        ctx.addIssue({ code: 'custom', message: parsed.problem });
        return z.NEVER;
      })
      .optional(),
    // Phase 9 (admin): allowlist and money-action thresholds; S6 daily limits (admin-write-env.ts).
    ADMIN_TELEGRAM_IDS: telegramIdList,
    ADMIN_CONFIRM_THRESHOLD_TIYIN: bigintString('100000000'),
    ADMIN_OPERATOR_REFUND_MAX_TIYIN: bigintString('50000000'),
    ...adminWriteEnvShape,
    // Closed beta gate on the money entry points (beta-env.ts).
    ...betaEnvShape,
    // Phase 3 (pricing): how far the real supplier cost may rise above the quoted cost before
    // fulfillment holds the order. Basis points (300 = 3%); stored on every quote as maxCost.
    PRICE_TOLERANCE_BPS: z.coerce.number().int().min(0).max(10_000).default(300),
    // Explicit opt-in to prices built from the worker's simulator sources (dry-run). Off unless set
    // and refused in production (checked below): a worker left in dry-run must never be able to
    // make the API sell at invented prices just because NODE_ENV is not "production".
    PRICING_ALLOW_SIMULATED: bool('false'),
    ...checkoutLimitShape,
    // Phase 4 (payments): provider credentials and top-up bounds.
    // Defaults come from TOPUP_DEFAULTS (packages/shared), the one place the owner's limits live.
    TOPUP_MIN_TIYIN: bigintString(String(TOPUP_DEFAULTS.MIN_TIYIN)),
    TOPUP_MAX_TIYIN: bigintString(String(TOPUP_DEFAULTS.MAX_TIYIN)),
    // Base amounts are multiples of this (1 000 so'm); the unique extra is added on top.
    TOPUP_STEP_TIYIN: bigintString(String(TOPUP_DEFAULTS.STEP_TIYIN)),
    // 24 h cap on top-ups for every account, and the lower one for accounts younger than 7 days.
    TOPUP_DAILY_MAX_TIYIN: bigintString(String(TOPUP_DEFAULTS.DAILY_MAX_TIYIN)),
    TOPUP_NEW_ACCOUNT_DAILY_MAX_TIYIN: bigintString(
      String(TOPUP_DEFAULTS.NEW_ACCOUNT_DAILY_MAX_TIYIN),
    ),
    // Suffix range, TTL, grace, new-account age and bank-feed heartbeat age (topup-env.ts).
    ...topupTuningShape,
    ...watchdogShape,
    // docs/07 «Rassilka»: daily cap, send rate.
    ...broadcastEnvShape,
    ...tonWalletEnvShape,
    // Keys the HMAC of the pay-link capability token (D-39). API-only; rotating it kills every
    // open pay link (docs/05 runbook). Production strength: env-security.ts.
    PAY_TOKEN_PEPPER: z.string(),
    CLICK_SERVICE_ID: z.string().optional(),
    CLICK_MERCHANT_ID: z.string().optional(),
    CLICK_SECRET_KEY: z.string().optional(),
    PAYME_MERCHANT_ID: z.string().optional(),
    PAYME_KEY: z.string().optional(),
    PAYME_TEST_MODE: bool('true'),
    UZUM_MERCHANT_ID: z.string().optional(),
    UZUM_SECRET: z.string().optional(),
    RAHMAT_MERCHANT_ID: z.string().optional(),
    RAHMAT_SECRET: z.string().optional(),
  })
  .superRefine((env, ctx) => {
    // This check also runs when a field already failed its own parse (then it holds the raw
    // string, and BigInt arithmetic would throw instead of reporting the field's own problem).
    const values = [
      env.TOPUP_MIN_TIYIN,
      env.TOPUP_MAX_TIYIN,
      env.TOPUP_STEP_TIYIN,
      env.TOPUP_DAILY_MAX_TIYIN,
      env.TOPUP_NEW_ACCOUNT_DAILY_MAX_TIYIN,
    ];
    const tuning = [
      env.TOPUP_LATE_GRACE_SEC,
      env.TOPUP_CAPACITY_HOLD_SEC,
      env.TOPUP_INTENT_TTL_SEC,
    ];
    if (tuning.every((value) => typeof value === 'number')) {
      for (const { name, message } of topupTuningProblems(env)) {
        ctx.addIssue({ code: 'custom', path: [name], message });
      }
    }
    if (!values.every((value) => typeof value === 'bigint')) return;
    for (const { name, message } of topupEnvProblems(env)) {
      ctx.addIssue({ code: 'custom', path: [name], message });
    }
  });

export type Env = Readonly<z.infer<typeof EnvSchema> & VoucherKeyConfig>;

// Carries every problem at once so an operator fixes the env in one pass. Messages name the
// variable and the reason, never the value (values may be secrets).
export class EnvValidationError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(
      `Invalid environment configuration (${problems.length} problem${problems.length === 1 ? '' : 's'}):\n` +
        problems.map((p) => `  - ${p}`).join('\n') +
        '\nSee apps/api/.env.example for the expected variables.',
    );
    this.name = 'EnvValidationError';
  }
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const clean = withoutBlanks(source);
  const problems: string[] = [];

  const parsed = EnvSchema.safeParse(clean);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const name = issue.path.map(String).join('.');
      // Zod messages never echo the input, but we also avoid relying on that for "missing".
      // Only a non-custom issue on an unset variable is "missing": a cross-field rule on a defaulted
      // variable (e.g. TOPUP_MIN_TIYIN vs the step) must keep its own message.
      const reason =
        issue.code !== 'custom' && issue.path.length === 1 && clean[name] === undefined
          ? 'is required but not set'
          : issue.message;
      problems.push(`${name || '(env)'}: ${reason}`);
    }
  }

  problems.push(...workerSecretProblems(clean));
  problems.push(...databaseUrlProblems(clean));
  problems.push(...duplicateSecretProblems(clean));
  problems.push(...telegramModeProblems(clean));
  const voucher = voucherKeySource(clean);
  problems.push(...betaEnvProblems(clean), ...voucher.problems);
  let productionReported: readonly string[] = [];

  if (clean.NODE_ENV === 'production') {
    productionReported = productionSecretProblems(clean);
    problems.push(...productionReported);
    // The parsed list, not the raw string: "," or " , " is non-blank text but trusts nobody.
    // (A malformed list is already reported by the schema.)
    const proxies = parseTrustedProxies(clean.TRUST_PROXY ?? '');
    if (proxies.ok && proxies.entries.length === 0) {
      problems.push(
        'TRUST_PROXY: is required in production (without it every client shares the proxy address and rate limits collapse into one bucket)',
      );
    }
    if (clean.SWAGGER_ENABLED === 'true') {
      problems.push(
        'SWAGGER_ENABLED: must not be "true" in production (the API docs would be public)',
      );
    }
    if (clean.PRICING_ALLOW_SIMULATED === 'true') {
      problems.push(
        'PRICING_ALLOW_SIMULATED: must not be "true" in production (customers would be quoted simulated prices)',
      );
    }
    for (const name of ['WEB_URL', 'ADMIN_URL', 'MINI_APP_URL']) {
      const value = clean[name];
      if (value !== undefined && !value.startsWith('https://')) {
        problems.push(`${name}: must use https in production`);
      }
    }
    problems.push(...adminOriginProblems(clean), ...checkoutLimitProblems(clean));
    // The Mini App button and bot links cannot work without it; dev may leave it empty.
    if (clean.MINI_APP_URL === undefined) problems.push('MINI_APP_URL: is required in production');
    // Bank-feed alerts (reviews, DEBITs, chain breaks) are the owner's only signal that money
    // waits for a decision: without the chat the notify jobs fail instead of vanishing (M2).
    if (clean.OWNER_ALERT_CHAT_ID === undefined) {
      problems.push('OWNER_ALERT_CHAT_ID: is required in production');
    }
  }

  // The production check above already names a placeholder; do not report it twice.
  const named = new Set(productionReported.map((p) => p.split(':')[0]));
  problems.push(...placeholderSecretProblems(clean).filter((p) => !named.has(p.split(':')[0])));

  if (!parsed.success || problems.length > 0) throw new EnvValidationError(problems);
  return Object.freeze({ ...parsed.data, ...voucher.config });
}

/**
 * The loader for the real process entry point (main.ts). On top of loadEnv it refuses
 * NODE_ENV=test unless running under Jest: that mode relaxes checks meant for test suites, so a
 * deployed process must not be able to opt into it. Kept out of loadEnv itself because tests
 * parse the schema directly with NODE_ENV=test.
 */
export function loadProcessEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const problem = testModeOutsideJestProblem(source);
  if (problem !== null) throw new EnvValidationError([problem]);
  return loadEnv(source);
}
