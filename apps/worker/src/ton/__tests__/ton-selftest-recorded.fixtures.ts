import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

// The owner's testnet record (`ton:selftest --record`, 2026-12-10T08:23Z, S12, docs/06): the
// recorder sanitized it into the staging folder, the lead read it and it is copied here unchanged.
// Our own accounts are role labels (<our-wallet>, <subwallet-1>, <subwallet-2>); every other
// address, hash and BOC is shortened (<addr:…>, <hash:…>, <hex:…>, <blob:N chars>) and message
// text is a length (<text:N chars>). Numbers (lt, fees, balances, chain times) are as recorded.

const DIR = join(__dirname, '..', '__fixtures__', 'ton-selftest-2026-12-10');

const HttpEntrySchema = z.object({
  atMs: z.number(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()),
  status: z.number(),
  error: z.string().nullable(),
  body: z.unknown(),
});
const ChainEntrySchema = z.object({
  atMs: z.number(),
  operation: z.string(),
  input: z.record(z.string(), z.unknown()),
  output: z.unknown(),
  error: z.string().nullable(),
});
const SummarySchema = z.object({
  network: z.string(),
  finished: z.boolean(),
  ok: z.boolean(),
  steps: z.array(z.object({ step: z.string(), ok: z.boolean(), status: z.string().nullable() })),
});

export type RecordedHttp = z.infer<typeof HttpEntrySchema>;
export type RecordedChain = z.infer<typeof ChainEntrySchema>;

export const FIXTURE_FILES = ['summary.json', 'http.json', 'chain.json'] as const;

export function fixtureText(name: (typeof FIXTURE_FILES)[number]): string {
  return readFileSync(join(DIR, name), 'utf8');
}

const parsed = (name: (typeof FIXTURE_FILES)[number]): unknown => JSON.parse(fixtureText(name));

export const recordedSummary = SummarySchema.parse(parsed('summary.json'));
export const recordedHttp: readonly RecordedHttp[] = z
  .array(HttpEntrySchema)
  .parse(parsed('http.json'));
export const recordedChain: readonly RecordedChain[] = z
  .array(ChainEntrySchema)
  .parse(parsed('chain.json'));

export function httpOf(method: string): RecordedHttp[] {
  return recordedHttp.filter((entry) => entry.method === method);
}

export function chainOf(operation: string): RecordedChain[] {
  return recordedChain.filter((entry) => entry.operation === operation);
}

/** A recorded value as a plain record (the fixture's JSON objects), or a test failure. */
export function recordOf(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected a recorded object');
  }
  return Object.fromEntries(Object.entries(value));
}

/** A recorded array of values, or a test failure. */
export function listOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('expected a recorded array');
  return Array.from(value as readonly unknown[]);
}

/** Follows a path of keys through recorded objects. */
export function at(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((current, key) => recordOf(current)[key], value);
}

/**
 * The recorded answer with its shortened hashes turned back into well-formed base64 (a synthetic
 * 32-byte value per label), so @ton/ton's codec reads it as it read the real one. BOCs (`data`)
 * are put in by the caller: the record keeps only their length.
 */
export function materialized(value: unknown): unknown {
  if (typeof value === 'string' && value.startsWith('<hash:')) {
    return createHash('sha256').update(value).digest('base64');
  }
  if (Array.isArray(value)) return value.map(materialized);
  if (typeof value === 'object' && value !== null) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, materialized(v)]));
  }
  return value;
}

/** Bigints as decimal strings: the form the recorder wrote the facts in. */
export function plain(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)),
  ) as unknown;
}
