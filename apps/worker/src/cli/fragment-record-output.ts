import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { FixtureSanitizer } from '../adapters/fragment/fixture-sanitizer';
import { headOf, pageExcerpt } from '../adapters/fragment/fragment-page';
import type { LeakCheck } from '../adapters/fragment/leak-check';
import type { Exchange } from './fragment-record-client';
import type { FlowResult, PerProduct, RecordedStep } from './fragment-record-flow';
import {
  OutputRefusal,
  assertLocalPath,
  assertNotInSecrets,
  inside,
  type PathPolicy,
} from './fragment-record-paths';

export { OutputRefusal, gitRootOf } from './fragment-record-paths';

// Where the recordings go (plan S0b, fix rounds): the tool writes into NO repository. Raw
// exchanges go to --out; sanitized copies that pass the independent leak check go to the
// --fixtures staging folder (outside ggpin-secrets, R-3). Both are local, outside every git
// repository (real paths, R-5), new or empty, and apart. The lead copies fixtures by hand.

const TEXT_LIMIT = 2000;

async function assertEmpty(dir: string, option: string): Promise<void> {
  if (existsSync(dir) && (await readdir(dir)).length > 0) {
    throw new OutputRefusal(`${option} folder is not empty`);
  }
}

function assertApartAndLocal(rawDir: string, stagingDir: string, policy: PathPolicy): void {
  // Local first: `inside` resolves real paths (file-system calls), which a network path must
  // never reach (audit L-1).
  assertLocalPath(rawDir, '--out', policy);
  assertLocalPath(stagingDir, '--fixtures', policy);
  if (inside(rawDir, stagingDir) || inside(stagingDir, rawDir)) {
    throw new OutputRefusal('--out and --fixtures must be two separate folders');
  }
  assertNotInSecrets(stagingDir, '--fixtures');
}

/** Both folders checked, created (0o700), then checked again on their real paths (R-5). */
export async function prepareOutputDirs(
  rawDir: string,
  stagingDir: string,
  policy: PathPolicy = { oneDriveRoots: [] },
): Promise<void> {
  assertApartAndLocal(rawDir, stagingDir, policy);
  await assertEmpty(rawDir, '--out');
  await assertEmpty(stagingDir, '--fixtures');
  await mkdir(rawDir, { recursive: true, mode: 0o700 });
  await mkdir(stagingDir, { recursive: true, mode: 0o700 });
  assertApartAndLocal(rawDir, stagingDir, policy);
}

export function rawFileName(index: number, step: string): string {
  return `${String(index + 1).padStart(2, '0')}-${step}.json`;
}

export function rawRecord(recorded: RecordedStep, at: Date): string {
  const record = { step: recorded.step, recordedAt: at.toISOString(), ...recorded.exchange };
  return `${JSON.stringify(record, null, 2)}\n`;
}

export async function writeRaw(dir: string, name: string, content: string): Promise<void> {
  await writeFile(path.join(dir, name), content, { mode: 0o600, flag: 'wx' });
}

type Body = { kind: 'json' | 'html-excerpt' | 'text'; value: unknown; full: string | null };

/** The body: JSON as is (walked later); HTML and text sanitized WHOLE first, then cut (R-1). */
function body(exchange: Exchange, clean: (text: string) => string): Body {
  const text = exchange.response.body;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed !== null && typeof parsed === 'object') {
      return { kind: 'json', value: parsed, full: null };
    }
  } catch {
    // not JSON: an HTML page or plain text below
  }
  const cleaned = clean(text);
  const type = exchange.response.headers.find(([k]) => k === 'content-type')?.[1] ?? '';
  if (/html/i.test(type) || /<html|<body|<script/i.test(text)) {
    return { kind: 'html-excerpt', value: pageExcerpt(cleaned), full: cleaned };
  }
  return { kind: 'text', value: headOf(cleaned, TEXT_LIMIT), full: cleaned };
}

export interface StagedFixture {
  readonly value: Record<string, unknown>;
  /** Whole sanitized bodies the excerpt was cut from: they must pass the leak check too. */
  readonly fullBodies: readonly string[];
}

/** The fixture shape: no request cookies, no header values, no full page. */
export function fixtureOf(
  recorded: RecordedStep,
  at: Date,
  clean: (text: string) => string,
): StagedFixture {
  const { request, response, redirects } = recorded.exchange;
  const url = new URL(request.url);
  const parsedBody = body(recorded.exchange, clean);
  const value = {
    step: recorded.step,
    recordedAt: at.toISOString(),
    request: { method: request.method, path: `${url.pathname}${url.search}`, form: request.form },
    response: {
      status: response.status,
      contentType: response.headers.find(([k]) => k === 'content-type')?.[1] ?? null,
      setCookieNames: response.setCookies.map((line) => (line.split('=')[0] ?? '').trim()),
      bodyKind: parsedBody.kind,
      body: parsedBody.value,
    },
    redirects,
  };
  return { value, fullBodies: parsedBody.full === null ? [] : [parsedBody.full] };
}

export interface NameSummary {
  /** Rule (a) for the owner: a read `found.name` is fully covered by --name (else strict text). */
  readonly ownerCovered: boolean;
  /** The --premium-holder search ran (its answer is always under strict text). */
  readonly holderSearched: boolean;
  /** Rule (a) for the holder: its `found.name` is fully covered by --premium-holder-name. */
  readonly holderCovered: boolean;
  /** Gift runs only: the --gift-recipient searches ran (always under strict text). */
  readonly giftRecipientSearched?: boolean;
  /** Gift runs only: rule (a) for the gift recipient (`found.name` covered by
   *  --gift-recipient-name). */
  readonly giftRecipientCovered?: boolean;
}

/** Own products always; the gift keys only on a gift run (`gift`). */
const perProduct = <T>(p: PerProduct<T>, gift: boolean): Partial<PerProduct<T>> => ({
  stars: p.stars,
  premium: p.premium,
  ...(gift ? { starsGift: p.starsGift, premiumGift: p.premiumGift } : {}),
});

export function summaryOf(result: FlowResult, at: Date, names: NameSummary): StagedFixture {
  const value = {
    tool: 'fragment-record',
    // 5: gift runs add payAddresses/linkPayloads starsGift + premiumGift, names.giftRecipient*.
    // 6: linkPayloads[].comment, the payload's comment with the request id replaced (Q-2).
    // 7: gift runs add `gift` (--gift-stars / --gift-months asked for); the comment shows its
    //    separators as code points (<U+000A>, <U+202F>, <U+002C>) instead of `?`;
    //    linkPayloads[].ref: refLength, refCharset, commentParse (never the Ref or a hash of it);
    //    --ref-repeat-check adds refRepeat { sameRef, sameRefKey, sameReqId }.
    format: 7,
    recordedAt: at.toISOString(),
    steps: result.steps.map((s) => ({
      step: s.step,
      status: s.exchange.response.status,
      fixture: `${s.step}.json`,
    })),
    skipped: result.skipped,
    stoppedBy: result.stoppedBy,
    apiHash: { found: result.apiHashLength !== null, length: result.apiHashLength },
    premiumApiHash: result.premiumApiHash,
    pageMarkers: result.markers,
    cookieNamesSupplied: result.cookieNames,
    setCookieNames: result.setCookieNames,
    // Fragment's pay addresses per product (a Premium address may differ: R10, E5).
    payAddresses: perProduct(result.payAddresses, names.giftRecipientSearched !== undefined),
    linkPayloads: perProduct(result.linkPayloads, names.giftRecipientSearched !== undefined),
    // 6: --recipient-age-check's answer to "is `recipient` the same 10 minutes later" (Q-4).
    recipientStable: result.recipientStable,
    names,
    // 7: what the gift steps asked for (the comment's <N> is read against it).
    ...(result.gift === null ? {} : { gift: result.gift }),
    // 7: --ref-repeat-check's answer (booleans only; the Refs are never written, SA L-7).
    ...(result.refRepeat === null ? {} : { refRepeat: result.refRepeat }),
    tonSent: false,
  };
  return { value, fullBodies: [] };
}

export type FixtureOutcome =
  | { readonly written: true; readonly file: string }
  | { readonly written: false; readonly file: string; readonly leaks: string[] };

/** Sanitizes, leak-checks the whole bodies and the exact text, writes only a clean fixture. */
export async function writeFixture(
  dir: string,
  file: string,
  staged: StagedFixture,
  sanitizer: FixtureSanitizer,
  leakCheck: LeakCheck,
): Promise<FixtureOutcome> {
  const text = `${JSON.stringify(sanitizer.sanitizeJson(staged.value), null, 2)}\n`;
  const leaks = new Set<string>(leakCheck(text));
  for (const full of staged.fullBodies) for (const rule of leakCheck(full)) leaks.add(rule);
  if (leaks.size > 0) return { written: false, file, leaks: [...leaks].sort() };
  await writeFile(path.join(dir, file), text, { mode: 0o600, flag: 'wx' });
  return { written: true, file };
}
