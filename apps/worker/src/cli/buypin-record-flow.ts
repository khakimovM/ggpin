import { parseArgs } from 'node:util';
import { BUYPIN_GAMES, isBuypinGame, type BuypinGame } from '../adapters/buypin/buypin-games';
import { BuypinError, BuypinHttp, type BuypinFetch } from '../adapters/buypin/buypin-http';
import { parsePlayerName } from '../adapters/buypin/buypin-parsers';
import { isAskable, visibleName, type BuypinPlayer } from '../adapters/buypin/buypin-player';
import { buypinRecordKey } from '../config/buypin-record-env';
import type { SecretFileReader } from '../config/secret-file';
import { orderFacts, priceFacts } from './buypin-record-facts';
import { holdsAny, shapeOf, type RecordedCall } from './buypin-shape';

// `buypin:record` (D-108): the owner runs it once with the shop key, to learn the real shape of
// BuyPin's answers. It can only read: BuypinHttp's closed call list holds no order call. What it
// writes is buypin-shape.ts's masked form, checked once more against the key, the player and the name.

export const RECORD_USAGE =
  'usage: buypin:record --out <buypin-record-*.json> [--game <key> --player <id> [--zone <zone>]]';

export interface RecordDeps {
  /** Tests only; the process environment otherwise. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly argv: readonly string[];
  readonly execArgv: readonly string[];
  readonly fetch: BuypinFetch;
  /** Creates the file; refuses to overwrite one. */
  readonly writeFile: (path: string, text: string) => void;
  readonly print: (line: string) => void;
  readonly pause: (ms: number) => Promise<void>;
  readonly readSecret?: SecretFileReader;
}

/** The only names it writes to: .gitignore keeps them out of the repo. */
const OUT_FILE = /(^|[/\\])buypin-record[A-Za-z0-9_-]*\.json$/;

/** Slower than one request a second: far under BuyPin's 60 a minute. */
const PAUSE_MS = 1_500;

interface RecordArgs {
  readonly out: string;
  readonly check: { readonly game: BuypinGame; readonly player: BuypinPlayer } | null;
}

/** Null for anything but the documented form. */
export function parseRecordArgs(argv: readonly string[]): RecordArgs | null {
  const text = { type: 'string' } as const;
  let given: { out?: string; game?: string; player?: string; zone?: string };
  try {
    const options = { out: text, game: text, player: text, zone: text };
    given = parseArgs({ args: [...argv], options, strict: true }).values;
  } catch {
    return null;
  }
  const { out, game, player: playerId, zone } = given;
  if (out === undefined || !OUT_FILE.test(out)) return null;
  if (game === undefined && playerId === undefined && zone === undefined) {
    return { out, check: null };
  }
  if (game === undefined || playerId === undefined || !isBuypinGame(game)) return null;
  const player = { playerId, zone: zone ?? null };
  return isAskable(game, player) ? { out, check: { game, player } } : null;
}

/** Exit code: 0 written, 1 refused at the end, 2 bad arguments or environment (nothing was sent). */
export async function recordBuypin(deps: RecordDeps): Promise<number> {
  const args = parseRecordArgs(deps.argv);
  if (args === null) {
    deps.print(RECORD_USAGE);
    return 2;
  }
  const { key, problems } = buypinRecordKey(deps.execArgv, deps.env, deps.readSecret);
  if (key === undefined) {
    problems.forEach(deps.print);
    return 2;
  }

  const http = new BuypinHttp({ fetch: deps.fetch, key });
  const calls: RecordedCall[] = [
    { op: 'ME' },
    ...BUYPIN_GAMES.map((game) => ({ op: 'PRODUCTS', game }) as const),
    ...(args.check === null
      ? []
      : [{ op: 'VALIDATE_PLAYER', game: args.check.game, ...args.check.player } as const]),
    { op: 'ORDERS' },
  ];
  const player = args.check?.player;
  const secrets = [player?.playerId ?? '', player?.zone ?? ''].filter((s) => s !== '');
  const answers: { label: object; op: RecordedCall['op']; answer?: { json: unknown } }[] = [];
  for (const call of calls) {
    const label = { op: call.op, ...('game' in call && { game: call.game }) };
    try {
      const { status, json } = await http.send(call);
      const name = call.op === 'VALIDATE_PLAYER' ? parsePlayerName(json)?.trim() : undefined;
      if (name) secrets.push(name, visibleName(name) ?? name);
      answers.push({ label: { ...label, status }, op: call.op, answer: { json } });
      deps.print(`${call.op} ${'game' in call ? call.game : ''} HTTP ${String(status)}`);
    } catch (error) {
      const code = error instanceof BuypinError ? error.code : 'UNEXPECTED';
      answers.push({ label: { ...label, error: code }, op: call.op });
      deps.print(`${call.op} ${'game' in call ? call.game : ''} failed: ${code}`);
    }
    await deps.pause(PAUSE_MS);
  }
  // Masked only now: the name is known after the price lists were read.
  const lists = answers.flatMap(({ op, answer }) =>
    op === 'PRODUCTS' && answer ? [answer.json] : [],
  );
  const records = answers.map(({ label, op, answer }) => {
    if (answer === undefined) return label;
    const body = shapeOf(op, answer.json, secrets);
    // What the owner must look at before `live` (docs/suppliers/buypin.md §7) is on the screen too.
    if (op === 'PRODUCTS') {
      const prices = priceFacts(answer.json);
      if (prices.currency === 'MISSING') {
        deps.print(`PRICES WITHOUT A CURRENCY ${JSON.stringify({ ...label, ...prices })}`);
      }
      return { ...label, prices, body };
    }
    if (op !== 'ORDERS') return { ...label, body };
    const assumptions = orderFacts(answer.json, lists, player?.playerId ?? null);
    deps.print(`ORDER LIST ${JSON.stringify(assumptions)}`);
    return { ...label, assumptions, body };
  });
  const text = JSON.stringify(records, null, 2);
  // A name with a quote or a control character is written escaped: both forms are looked for.
  const written = secrets.flatMap((secret) => [secret, JSON.stringify(secret).slice(1, -1)]);
  if (key.isInside(text) || holdsAny(text, written)) {
    deps.print('refused: the masked text still holds the key, the player id, the zone or the name');
    deps.print('nothing written; a short id, zone or name can match by chance: try another player');
    return 1;
  }
  deps.writeFile(
    args.out,
    `${JSON.stringify({ recordedAt: new Date().toISOString(), records }, null, 2)}\n`,
  );
  deps.print('written (masked)');
  return 0;
}
