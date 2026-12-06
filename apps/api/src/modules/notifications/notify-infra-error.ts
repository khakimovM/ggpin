// P11-S6 CR #1 / SA L-1 (round 5): the errors a worker-queue notify job may wait out. A POSITIVE
// allowlist: a lost or refused database connection, a Redis connection gone, a network failure.
// Everything else (a render bug like TranslationError, a ZodError, a TypeError, a constraint
// violation) is deterministic and fails the ordinary way: retrying it every 15-30 s for 48 h would
// only hide it behind a warning.

/** Prisma error codes of a lost or unreachable database (docs: P1001/P1002/P1008/P1017/P2024/P2037). */
const PRISMA_CONNECTION_CODES: ReadonlySet<string> = new Set([
  'P1001', // can't reach the database server
  'P1002', // the server was reached but timed out
  'P1008', // operations timed out
  'P1017', // server has closed the connection
  'P2024', // timed out fetching a connection from the pool
  'P2037', // too many database connections
]);

/** Driver adapter error kinds (@prisma/driver-adapter-utils) of a connection problem. */
const ADAPTER_CONNECTION_KINDS: ReadonlySet<string> = new Set([
  'DatabaseNotReachable',
  'ConnectionClosed',
  'SocketTimeout',
  'TooManyConnections',
]);

/** PostgreSQL SQLSTATEs of a connection problem: class 08, admin/crash shutdown, starting up. */
const POSTGRES_CONNECTION_CODES: ReadonlySet<string> = new Set([
  '57P01',
  '57P02',
  '57P03',
  '53300',
]);

/** Node socket error codes (pg, ioredis, fetch). */
const NETWORK_CODES: ReadonlySet<string> = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EPIPE',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENETDOWN',
  'EAI_AGAIN',
  'ENOTFOUND',
]);

/** Messages of connection errors that carry no code (node-postgres, pg-pool, ioredis). */
const CONNECTION_MESSAGES: readonly string[] = [
  'Connection terminated',
  'timeout exceeded when trying to connect',
  'Connection is closed.',
];

const MAX_CAUSE_DEPTH = 4;

function field(value: object, key: string): unknown {
  return (value as Record<string, unknown>)[key];
}

function adapterKindIsConnection(cause: unknown): boolean {
  if (typeof cause !== 'object' || cause === null) return false;
  const kind = field(cause, 'kind');
  if (typeof kind !== 'string') return false;
  if (ADAPTER_CONNECTION_KINDS.has(kind)) return true;
  const code = field(cause, 'code');
  return (
    kind === 'postgres' &&
    typeof code === 'string' &&
    (code.startsWith('08') || POSTGRES_CONNECTION_CODES.has(code))
  );
}

/** True only for an error of a lost or unreachable database, Redis or network (and its causes). */
export function isInfraError(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null || depth > MAX_CAUSE_DEPTH) return false;
  const name = field(error, 'name');
  const code = field(error, 'code');
  const message = field(error, 'message');
  if (name === 'PrismaClientInitializationError' || name === 'MaxRetriesPerRequestError') {
    return true;
  }
  if (name === 'PrismaClientKnownRequestError') {
    if (typeof code === 'string' && PRISMA_CONNECTION_CODES.has(code)) return true;
    const meta = field(error, 'meta');
    const adapter =
      typeof meta === 'object' && meta !== null ? field(meta, 'driverAdapterError') : null;
    if (typeof adapter === 'object' && adapter !== null) {
      return adapterKindIsConnection(field(adapter, 'cause'));
    }
    return false;
  }
  if (name === 'DriverAdapterError') return adapterKindIsConnection(field(error, 'cause'));
  if (typeof code === 'string' && NETWORK_CODES.has(code)) return true;
  if (typeof message === 'string' && CONNECTION_MESSAGES.some((m) => message.startsWith(m))) {
    return true;
  }
  return isInfraError(field(error, 'cause'), depth + 1);
}
