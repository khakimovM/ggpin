export type BuypinErrorCode =
  // This side: nothing was sent. BUDGET: no request left in our own budget, or a 429 closed the lane.
  | 'BAD_CALL'
  | 'BUDGET'
  // The exchange.
  | 'REDIRECT'
  | 'TIMEOUT'
  | 'ABORTED'
  | 'NETWORK'
  | 'TOO_LARGE'
  // The answer. RATE_LIMITED: their 429.
  | 'RATE_LIMITED'
  | 'AUTH'
  | 'REFUSED'
  | 'NOT_FOUND'
  | 'SERVER'
  | 'SHAPE'
  // The order list was read, but none of our own orders is in it: it is not (all of) our list.
  | 'LIST_NOT_OURS';

/** A fixed code: never the URL, the key, the player id or the answer's text. */
export class BuypinError extends Error {
  constructor(readonly code: BuypinErrorCode) {
    super(`buypin request failed: ${code}`);
    this.name = 'BuypinError';
  }
}
