import { Injectable } from '@nestjs/common';
import { RedisService } from '../../infra/redis/redis.service';

// P11-S6 round 5: the api's own Redis keys of the worker notify queues, under `notify:*` (api only
// in the role ACL, REDIS_KEY_OWNERS). A worker role can neither read nor forge them, so what they
// measure is the api's view, never a producer's.
//   notify:defer:<queue>:<jobId>          when the api first saw the job fail on infrastructure;
//   notify:stale:<source>:<kind>:<hour>   the job id of the one late critical alert per source, kind
//                                         and api hour;
//   notify:cap:<source>:<kind>:<hour>     the SET of row-less job ids of a kind the api let through
//                                         this hour.
// Both are tied to the job id (round 6, CR #1 / SA R5-1): a deferred or retried job (a DB outage
// while it renders, a failed enqueue of one partner's copy) passes again on its own slot and never
// takes a second one.

/** A first-seen mark outlives the 48 h a job may be waited out by an hour. */
export const NOTIFY_DEFER_KEY_TTL_SEC = 49 * 60 * 60;
/** A late-alert claim and an hourly set cover their api hour (and a little of the next). */
const STALE_CLAIM_TTL_SEC = 2 * 60 * 60;

export const notifyDeferKey = (queue: string, jobId: string): string =>
  `notify:defer:${queue}:${jobId}`;
export const notifyStaleKey = (source: string, kind: string, hour: number): string =>
  `notify:stale:${source}:${kind}:${String(hour)}`;
export const notifyCapKey = (source: string, kind: string, hour: number): string =>
  `notify:cap:${source}:${kind}:${String(hour)}`;

// KEYS[1] the hour's set; ARGV: job id, limit, ttl s. 1: the job may render (already in, or a free
// slot taken now); 0: the hour is full for other jobs.
const ADMIT_ROWLESS = `
if redis.call('SISMEMBER', KEYS[1], ARGV[1]) == 1 then return 1 end
if redis.call('SCARD', KEYS[1]) < tonumber(ARGV[2]) then
  redis.call('SADD', KEYS[1], ARGV[1])
  redis.call('EXPIRE', KEYS[1], tonumber(ARGV[3]))
  return 1
end
return 0
`;

@Injectable()
export class NotifyApiKeysRepository {
  constructor(private readonly redis: RedisService) {}

  /**
   * When the api first saw this job fail on infrastructure (epoch ms, api clock): `nowMs` the first
   * time, the stored mark after that (SET NX ... GET). Null when the mark is not a number.
   */
  async firstDeferredAt(queue: string, jobId: string, nowMs: number): Promise<number | null> {
    const previous = await this.redis.client.set(
      notifyDeferKey(queue, jobId),
      String(nowMs),
      'EX',
      NOTIFY_DEFER_KEY_TTL_SEC,
      'NX',
      'GET',
    );
    if (previous === null) return nowMs;
    const at = Number(previous);
    return Number.isSafeInteger(at) ? at : null;
  }

  /**
   * True when this row-less job may render in this api hour: it already holds a slot, or one of
   * `limit` is free and it takes it now (one atomic script; the set lives 2 h).
   */
  async admitRowlessAlert(
    source: string,
    kind: string,
    hour: number,
    jobId: string,
    limit: number,
  ): Promise<boolean> {
    const key = notifyCapKey(source, kind, hour);
    const admitted = await this.redis.client.eval(
      ADMIT_ROWLESS,
      1,
      key,
      jobId,
      String(limit),
      String(STALE_CLAIM_TTL_SEC),
    );
    return admitted === 1;
  }

  /**
   * True for the late critical alert that holds this source, kind and api hour: the first job to
   * claim it, and the same job again on a retry (SET NX GET of its job id).
   */
  async claimStaleAlert(
    source: string,
    kind: string,
    hour: number,
    jobId: string,
  ): Promise<boolean> {
    const previous = await this.redis.client.set(
      notifyStaleKey(source, kind, hour),
      jobId,
      'EX',
      STALE_CLAIM_TTL_SEC,
      'NX',
      'GET',
    );
    return previous === null || previous === jobId;
  }
}
