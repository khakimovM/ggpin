import { Logger } from '@nestjs/common';
import type { BuypinGame } from './buypin-games';
import { BuypinError, type BuypinAnswer, type BuypinCall, type BuypinHttp } from './buypin-http';
import { isRefusalBody, parseAccount, parsePrices, type BuypinAccount } from './buypin-parsers';
import {
  BuypinPlayerVerdicts,
  isAskable,
  type BuypinPlayer,
  type BuypinPlayerCheck,
} from './buypin-player';
import type { BuypinLane, BuypinRateLimiter } from './buypin-rate-limit';

/** The documented meaning of a status (docs/suppliers/buypin.md), or null for 200. */
export function statusError({ status, json }: BuypinAnswer): BuypinError | null {
  if (status === 200) return null;
  if (status === 401) return new BuypinError('AUTH');
  // A 403 that is not BuyPin's own error body comes from something in front of it (a proxy, a bot
  // check): it says nothing about our key, like an outage.
  if (status === 403) return new BuypinError(isRefusalBody(json) ? 'AUTH' : 'SERVER');
  if (status === 404) return new BuypinError('NOT_FOUND');
  if (status === 422) return new BuypinError('REFUSED');
  if (status === 429) return new BuypinError('RATE_LIMITED');
  return new BuypinError(status >= 500 ? 'SERVER' : 'SHAPE');
}

/** The longest an order's own read waits for a token of its lane (buypin-rate-limit.ts). */
export const BUYPIN_ORDER_TOKEN_WAIT_MS = 5_000;

/**
 * BuyPin as the worker reads it (D-108): the account, the prices and the player check. Nothing here
 * can spend the balance (it is given `send` only; the purchase is buypin-orders.ts). Every request
 * takes one token of the process's budget first; nothing is retried here, the caller's next run asks
 * again. `lane`: 'ORDER' for what a paid order asks, so it never waits for the customers' checks.
 */
export class BuypinClient {
  private readonly verdicts = new BuypinPlayerVerdicts();
  private readonly logger = new Logger(BuypinClient.name);

  constructor(
    private readonly http: Pick<BuypinHttp, 'send'>,
    private readonly limiter: BuypinRateLimiter,
  ) {}

  async account(signal?: AbortSignal): Promise<BuypinAccount> {
    return parseAccount(await this.read({ op: 'ME' }, signal));
  }

  /** What each pack of the game that can be bought now costs us, in micro-USDT, by product id. */
  async prices(
    game: BuypinGame,
    signal?: AbortSignal,
    lane: 'READ' | 'ORDER' = 'READ',
  ): Promise<ReadonlyMap<string, bigint>> {
    const json = await this.read({ op: 'PRODUCTS', game }, signal, lane);
    return parsePrices(json, (fields) => {
      this.logger.warn(
        `the ${game} price list: a price without \`currency\` beside fields we do not know (${fields.join(', ')}): not priced`,
      );
    });
  }

  /**
   * Never throws for an outage: "could not tell" is UNAVAILABLE (fulfillment-adapter.ts). The answer
   * becomes a RecipientCheckResult through recipientResult(), which needs the moment of the check.
   */
  async validatePlayer(
    game: BuypinGame,
    player: BuypinPlayer,
    signal?: AbortSignal,
    lane: 'LOOKUP' | 'ORDER' = 'LOOKUP',
  ): Promise<BuypinPlayerCheck> {
    // A form that does not fit the game is a catalog mistake, not a missing player.
    if (!isAskable(game, player)) return { status: 'UNAVAILABLE' };
    try {
      const call = { op: 'VALIDATE_PLAYER', game, ...player } as const;
      return this.verdicts.resultOf(game, player, await this.exchange(call, lane, signal));
    } catch (error) {
      return this.verdicts.failed(error);
    }
  }

  /** One read; everything but a 200 is a BuypinError. */
  async read(
    call: BuypinCall,
    signal?: AbortSignal,
    lane: 'READ' | 'ORDER' = 'READ',
  ): Promise<unknown> {
    const answer = await this.exchange(call, lane, signal);
    const error = statusError(answer);
    if (error !== null) throw error;
    return answer.json;
  }

  private async exchange(
    call: BuypinCall,
    lane: BuypinLane,
    signal?: AbortSignal,
  ): Promise<BuypinAnswer> {
    const granted =
      lane === 'ORDER'
        ? await this.limiter.waitFor(lane, BUYPIN_ORDER_TOKEN_WAIT_MS, signal)
        : this.limiter.take(lane);
    if (!granted) throw new BuypinError('BUDGET');
    const answer = await this.http.send(call, signal);
    if (answer.status === 429) this.limiter.pause(lane, answer.retryAfterSec);
    return answer;
  }
}
