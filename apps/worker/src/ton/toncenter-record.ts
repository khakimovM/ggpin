import type { TonHttpAdapter } from './toncenter-http';

// The toncenter tap of `ton:selftest --record` (S12, plan Q-15, docs/06 L-1). It sits between the
// TonClient and its transport and hands every exchange to a recorder: the JSON-RPC method and
// params of the request (never its headers: the X-API-Key travels only there) and the status and
// raw body of the answer, the error answers included (toncenter's "not found" is an HTTP 404
// whose body nobody has recorded yet). It never changes what the client gets. Only the self-test
// builds it; the live worker's gateway has no recorder.

export interface ToncenterExchange {
  /** The JSON-RPC method (`getAddressInformation`, `tryLocateResultTx`, ...) or `unknown`. */
  readonly method: string;
  /** The request's params as sent (sanitized by the recorder before anything is written). */
  readonly params: unknown;
  /** True for the fresh-socket client that confirms an EXPIRY observation. */
  readonly fresh: boolean;
  /** The HTTP status, or null when no answer came (timeout, network, refused transport). */
  readonly status: number | null;
  /** The raw answer body, or null when there was none. */
  readonly body: string | null;
  /** The transport's error code or name when the call failed (never its message). */
  readonly error: string | null;
}

export interface ToncenterRecorder {
  exchange(entry: ToncenterExchange): void;
}

function field(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value
    ? Reflect.get(value, name)
    : undefined;
}

function requestOf(data: unknown): { method: string; params: unknown } {
  if (typeof data !== 'string') return { method: 'unknown', params: null };
  try {
    const parsed: unknown = JSON.parse(data);
    const method = field(parsed, 'method');
    return {
      method: typeof method === 'string' && /^[A-Za-z]{1,64}$/.test(method) ? method : 'unknown',
      params: field(parsed, 'params') ?? null,
    };
  } catch {
    return { method: 'unknown', params: null };
  }
}

const textOf = (data: unknown): string | null =>
  typeof data === 'string' ? data : data === undefined ? null : JSON.stringify(data);

function errorCodeOf(error: unknown): string {
  const code = field(error, 'code');
  if (typeof code === 'string' && /^[A-Z_]{1,40}$/.test(code)) return code;
  return error instanceof Error ? error.name : 'unknown';
}

/** SA I-4: recording never changes the answer, so a recorder that fails is ignored. */
function quietly(record: () => void): void {
  try {
    record();
  } catch {
    // the exchange goes unrecorded; the client still gets exactly what the transport gave
  }
}

/** `inner` with every exchange handed to `recorder`; answers and errors pass through unchanged. */
export function recordingAdapter(
  inner: TonHttpAdapter,
  recorder: ToncenterRecorder,
  fresh: boolean,
): TonHttpAdapter {
  return async (config) => {
    let request: { method: string; params: unknown } = { method: 'unknown', params: null };
    quietly(() => {
      request = requestOf(config.data);
    });
    const { method, params } = request;
    let response: Awaited<ReturnType<TonHttpAdapter>>;
    try {
      response = await inner(config);
    } catch (error) {
      quietly(() => {
        const answer = field(error, 'response');
        const status = field(answer, 'status');
        recorder.exchange({
          method,
          params,
          fresh,
          status: typeof status === 'number' ? status : null,
          body: textOf(field(answer, 'data')),
          error: errorCodeOf(error),
        });
      });
      throw error;
    }
    quietly(() => {
      const body = textOf(response.data);
      recorder.exchange({ method, params, fresh, status: response.status, body, error: null });
    });
    return response;
  };
}
