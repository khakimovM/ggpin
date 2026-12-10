/**
 * A fetch (or its body read) ended by its AbortSignal: `AbortSignal.timeout(ms)` rejects with a
 * DOMException named 'TimeoutError', an aborted controller with one named 'AbortError'. Read by
 * NAME, never by `instanceof Error`: a DOMException is an Error in Node's own realm, but not in
 * another realm (a jest vm context, a worker's globals), where `instanceof Error` is false and a
 * timeout would be filed as NETWORK. Anything else (a TypeError 'fetch failed', a string) is not one.
 */
export function isFetchTimeout(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('name' in error)) return false;
  return error.name === 'TimeoutError' || error.name === 'AbortError';
}
