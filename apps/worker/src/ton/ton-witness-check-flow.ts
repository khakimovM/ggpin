import { EnvValidationError } from '../config/env';
import type { SecretFileReader } from '../config/secret-file';
import { loadTonWitnessCheckEnv, type WitnessCheckEnv } from '../config/ton-witness-cli-env';
import { TonWitnessKey, type TonWitnessConfig } from '../config/ton-witness-env';
import type { WitnessFetch } from './tonapi-witness';
import { MasterchainHeadSchema } from './tonapi-schemas';

// `ton:witness-check` (SA L-3, p11 audit 2026-12-07): proves that a tonapi key works BEFORE it
// replaces the live one (SECRETS-TONAPI.md 3b) and before the old key is revoked (4). One GET of
// the masterchain head with the key as `Authorization: Bearer`, nothing else. What it reports is
// the HTTP status and a verdict only: never the key, the response body or a header.
//
// Negative control (CR M2, SA F-1): tonapi's refusal of a wrong Bearer is not documented, and an
// anonymous request may be served. So the SAME run first sends a random token of the key's length
// and alphabet (TonWitnessKey.controlToken, SA I-1) and requires
// KEY_REFUSED (401/403); only then is the real key tried. PASSED needs both. Done inside the CLI, not
// as a separate runbook step: no shell state (NEG_OK) can be skipped, lost or faked between steps.

export const WITNESS_CHECK_PATH = '/v2/blockchain/masterchain-head';
const MAX_BODY_BYTES = 64 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

export type WitnessCheckVerdict =
  'PASSED' | 'KEY_REFUSED' | 'RATE_LIMITED' | 'HTTP_ERROR' | 'BAD_ANSWER' | 'NETWORK' | 'TIMEOUT';

export interface WitnessCheckResult {
  readonly ok: boolean;
  /** The HTTP status, or null when no answer came (network error, timeout). */
  readonly status: number | null;
  readonly verdict: WitnessCheckVerdict;
}

export interface WitnessCheckOptions {
  readonly witness: TonWitnessConfig;
  readonly fetch: WitnessFetch;
  readonly timeoutMs?: number;
}

const result = (status: number | null, verdict: WitnessCheckVerdict): WitnessCheckResult => ({
  ok: verdict === 'PASSED',
  status,
  verdict,
});

export async function runWitnessCheck(options: WitnessCheckOptions): Promise<WitnessCheckResult> {
  let response: Response;
  try {
    response = await options.fetch(`${options.witness.endpoint}${WITNESS_CHECK_PATH}`, {
      method: 'GET',
      headers: {
        accept: 'application/json',
        authorization: options.witness.key.authorizationHeader(),
      },
      redirect: 'error',
      signal: AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch (error) {
    return result(null, isTimeout(error) ? 'TIMEOUT' : 'NETWORK');
  }
  const status = response.status;
  if (status !== 200) {
    await response.body?.cancel().catch(() => undefined);
    if (status === 401 || status === 403) return result(status, 'KEY_REFUSED');
    if (status === 429) return result(status, 'RATE_LIMITED');
    return result(status, 'HTTP_ERROR');
  }
  // A 200 that is not a masterchain head (a captive portal, a proxy page) proves nothing.
  const body = await boundedText(response);
  if (typeof body !== 'string') return result(status, body.verdict);
  let json: unknown;
  try {
    json = JSON.parse(body) as unknown;
  } catch {
    return result(status, 'BAD_ANSWER');
  }
  return result(status, MasterchainHeadSchema.safeParse(json).success ? 'PASSED' : 'BAD_ANSWER');
}

/** The one line the CLI prints: status and verdict only. */
export function witnessCheckLine(report: WitnessCheckResult): string {
  const status = report.status === null ? 'no HTTP answer' : `HTTP ${report.status}`;
  return `${status}, ${report.verdict}`;
}

export interface ControlledCheck {
  readonly ok: boolean;
  /** The random token's answer: must be KEY_REFUSED. */
  readonly control: WitnessCheckResult;
  /** The real key's answer; null when the control failed (the key is then not sent). */
  readonly key: WitnessCheckResult | null;
}

/** The negative control, then the real key (see the header). */
export async function runControlledWitnessCheck(
  options: WitnessCheckOptions & { readonly controlToken?: string },
): Promise<ControlledCheck> {
  const controlWitness = {
    endpoint: options.witness.endpoint,
    key: new TonWitnessKey(options.controlToken ?? options.witness.key.controlToken()),
  };
  const control = await runWitnessCheck({ ...options, witness: controlWitness });
  if (control.verdict !== 'KEY_REFUSED') return { ok: false, control, key: null };
  const key = await runWitnessCheck(options);
  return { ok: key.ok, control, key };
}

/** The one line the CLI prints: both answers, the key's source (no path) and the result. */
export function controlledCheckLine(
  report: ControlledCheck,
  source: WitnessCheckEnv['source'],
): string {
  const key = report.key === null ? 'not sent' : witnessCheckLine(report.key);
  const result = report.ok
    ? 'PASSED'
    : report.key === null
      ? `CONTROL_FAILED reason=${controlFailure(report.control)}`
      : 'FAILED';
  return `control=[${witnessCheckLine(report.control)}] key=[${key}] source=${source} RESULT=${result}`;
}

/**
 * Why the control was not refused (CR minor, SECRETS-TONAPI.md 3b): `served` — tonapi answered the
 * random token with HTTP 200, so a wrong key is not caught and the check proves nothing (STOP, tell
 * the owner); `unavailable` — no verdict either way (429, a network error, a timeout, another
 * status): try again later from 3a.
 */
export function controlFailure(control: WitnessCheckResult): 'served' | 'unavailable' {
  return control.status === 200 ? 'served' : 'unavailable';
}

export interface WitnessCheckMainDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly readSecret?: SecretFileReader;
  readonly execArgv?: readonly string[];
  readonly fetch: WitnessFetch;
  readonly write: (line: string) => void;
  readonly controlToken?: string;
}

/** The CLI: exit 0 = control refused AND key PASSED, 1 = anything else, 2 = env or key file refused. */
export async function witnessCheckMain(deps: WitnessCheckMainDeps): Promise<number> {
  let loaded: WitnessCheckEnv;
  try {
    loaded = loadTonWitnessCheckEnv(deps.env, deps.readSecret, deps.execArgv);
  } catch (error) {
    // An env problem names variables only; anything else is reported by its kind, not its text.
    deps.write(error instanceof EnvValidationError ? error.message : 'unexpected error');
    return 2;
  }
  const report = await runControlledWitnessCheck({
    witness: loaded.witness,
    fetch: deps.fetch,
    ...(deps.controlToken === undefined ? {} : { controlToken: deps.controlToken }),
  });
  deps.write(controlledCheckLine(report, loaded.source));
  return report.ok ? 0 : 1;
}

/** The body as text, or the verdict when it is too big, cut short or timed out (CR n3). */
async function boundedText(response: Response): Promise<string | { verdict: WitnessCheckVerdict }> {
  const body = response.body;
  if (body === null) return { verdict: 'BAD_ANSWER' };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) {
        await reader.cancel();
        return { verdict: 'BAD_ANSWER' };
      }
      chunks.push(value);
    }
  } catch (error) {
    return { verdict: isTimeout(error) ? 'TIMEOUT' : 'NETWORK' };
  }
  return Buffer.concat(chunks).toString('utf8');
}

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}
