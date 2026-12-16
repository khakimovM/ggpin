import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { BuypinApiKey } from '../../../config/buypin-env';
import { BuypinClient } from '../buypin-client';
import { BUYPIN_BASE_URL, BuypinHttp } from '../buypin-http';
import { BuypinOrders } from '../buypin-orders';
import { BuypinRateLimiter } from '../buypin-rate-limit';
import { TEST_KEY } from './buypin-fakes';

// D-108: a purchase leaves this process ONCE. Here Node's real fetch talks to a local server that
// receives the whole request and then fails in the ways a connection can fail: whatever a fetch
// implementation might want to repeat (it does repeat a plain body on 421), the server must have
// seen one POST. Nothing leaves the machine.

type Answer = (req: IncomingMessage, res: ServerResponse) => void;

const BODY = '{"product_id":"60","user_id":"1"}';

/** Where an answer comes, a busy machine must not turn it into a TIMEOUT. */
const ANSWERED_MS = 5_000;
const SILENT_MS = 400;

async function purchaseAgainst(answer: Answer, timeoutMs: number, warm: boolean) {
  let posts = 0;
  let whole = false;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => (body += String(chunk)));
    req.on('end', () => {
      if (req.method !== 'POST') return void res.end('{}');
      posts += 1;
      // As a plain POST: its length in the header, not chunked.
      whole = body === BODY && req.headers['content-length'] === String(BODY.length);
      answer(req, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  const http = new BuypinHttp({
    fetch: (url, init) => fetch(url.replace(BUYPIN_BASE_URL, base), init),
    key: new BuypinApiKey(TEST_KEY),
  });
  const limiter = new BuypinRateLimiter();
  const orders = new BuypinOrders(http, new BuypinClient(http, limiter), limiter);
  try {
    // A kept-alive connection: the one a client is most tempted to retry on.
    if (warm) await http.send({ op: 'ME' });
    const placed = await orders.place(
      { game: 'oxide', productId: '60' },
      { playerId: '1', zone: null },
      timeoutMs,
    );
    // Time for a repeat that should not come.
    await new Promise((resolve) => setTimeout(resolve, 100));
    return { placed, posts, whole };
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

const status =
  (code: number, headers: Record<string, string> = {}): Answer =>
  (_req, res) =>
    void res.writeHead(code, headers).end('{}');

it.each<readonly [string, Answer, string]>([
  ['the connection is reset', (req) => void req.socket.destroy(), 'NETWORK'],
  ['no answer at all', () => undefined, 'TIMEOUT'],
  ['the answer stops half way', (_req, res) => void res.writeHead(201).write('{"succ'), 'TIMEOUT'],
  ['421 misdirected', status(421), 'SHAPE'],
  ['408 request timeout', status(408, { connection: 'close' }), 'SHAPE'],
  ['425 too early', status(425), 'SHAPE'],
  ['503 with Retry-After', status(503, { 'retry-after': '0' }), 'SERVER'],
  ['307 to the same place', status(307, { location: '/elsewhere' }), 'REDIRECT'],
])('%s: one POST, and the order may exist', async (_name, answer, code) => {
  for (const warm of [false, true]) {
    const timeoutMs = code === 'TIMEOUT' ? SILENT_MS : ANSWERED_MS;
    expect(await purchaseAgainst(answer, timeoutMs, warm)).toEqual({
      placed: { kind: 'UNKNOWN', code },
      posts: 1,
      whole: true,
    });
  }
});
