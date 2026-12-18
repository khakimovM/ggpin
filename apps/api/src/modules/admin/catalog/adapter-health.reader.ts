import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ADAPTER_HEALTH_TTL_MS,
  HEALTH_PUBLISHING_ADAPTERS,
  adapterHealthKey,
  decodeAdapterHealth,
  type AdapterHealth,
} from '@repo/shared';
import { CLOCK, type Clock } from '../../../common/clock/clock';
import { OVERSIZED, readBounded } from '../../../infra/redis/bounded-read';
import { RedisService } from '../../../infra/redis/redis.service';

/** A published supplier health, as the admin route shows it (docs/04 `health`, `healthCheckedAt`). */
export interface RouteHealth {
  readonly health: AdapterHealth;
  readonly checkedAt: Date;
}

/** Adapter code -> its published health; an adapter missing here is UNKNOWN. */
export type RouteHealthLookup = ReadonlyMap<string, RouteHealth>;

export const NO_ROUTE_HEALTH: RouteHealthLookup = new Map();

/** The catalog page does not wait longer than this for Redis: past it every route is UNKNOWN. */
export const ROUTE_HEALTH_READ_TIMEOUT_MS = 500;

/**
 * Reads `adapter:health:<code>` that the fulfillment worker publishes (worker adapter-health
 * publisher) for the adapters that publish one (HEALTH_PUBLISHING_ADAPTERS), read-only under the
 * api's `%R~adapter:health:*` ACL grant and bounded to 64 bytes (SA L-7). Fail closed to UNKNOWN:
 * a missing key (no worker, an expired TTL), a value the worker would not write, one older than two
 * TTLs or from the future, a Redis error or a slow Redis. Never throws.
 */
@Injectable()
export class AdapterHealthReader {
  private readonly logger = new Logger(AdapterHealthReader.name);
  /** In a failing streak (e.g. NOPERM before the ACL grant): one warning, not one per page view. */
  private failing = false;

  constructor(
    private readonly redis: RedisService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async snapshot(): Promise<RouteHealthLookup> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<RouteHealthLookup>((resolve) => {
      timer = setTimeout(() => resolve(NO_ROUTE_HEALTH), ROUTE_HEALTH_READ_TIMEOUT_MS);
    });
    try {
      return await Promise.race([this.read(), timeout]);
    } catch (error) {
      // Once per streak; the name only: a driver message may carry connection details.
      if (!this.failing) {
        this.logger.warn(`adapter health unreadable: ${error instanceof Error ? error.name : '?'}`);
      }
      this.failing = true;
      return NO_ROUTE_HEALTH;
    } finally {
      clearTimeout(timer);
    }
  }

  private async read(): Promise<RouteHealthLookup> {
    const nowMs = this.clock.now().getTime();
    const found = new Map<string, RouteHealth>();
    for (const adapter of HEALTH_PUBLISHING_ADAPTERS) {
      const raw = await readBounded(this.redis.client, adapterHealthKey(adapter));
      if (raw === null || raw === OVERSIZED) continue;
      const record = decodeAdapterHealth(raw);
      if (record === null) continue;
      const ageMs = nowMs - record.checkedAtMs;
      if (ageMs > 2 * ADAPTER_HEALTH_TTL_MS || ageMs < -ADAPTER_HEALTH_TTL_MS) continue;
      found.set(adapter, { health: record.health, checkedAt: new Date(record.checkedAtMs) });
    }
    if (this.failing) this.logger.log('adapter health is readable again');
    this.failing = false;
    return found;
  }
}
