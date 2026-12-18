import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  ADAPTER_HEALTH_PUBLISH_EVERY_MS,
  ADAPTER_HEALTH_TTL_MS,
  BUYPIN_ADAPTER,
  adapterHealthKey,
  encodeAdapterHealth,
  type AdapterMode,
} from '@repo/shared';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/config.module';
import { FULFILL_ADAPTERS, type AdapterRegistry } from '../../fulfillment/fulfill-tokens';
import { RedisService } from '../../infra/redis/redis.service';
import { BuypinHealth } from '../buypin/buypin-health';
import { buypinPublication } from './buypin-publication';

type PublisherConfig = Pick<WorkerConfig, 'BUYPIN' | 'FULFILLMENT_DRY_RUN'>;

/**
 * Mirrors BuyPin's health to `adapter:health:BUYPIN` for the admin panel (docs/04 route `health`):
 * once the boot look has an answer, then every ADAPTER_HEALTH_PUBLISH_EVERY_MS, with a TTL of three
 * periods. A worker that stops (or crashes) leaves no value, and the api answers UNKNOWN instead of a
 * stale OK. It writes the status, a reason code and the mode only: no key, no balance. It makes no
 * request to BuyPin itself (the watch's own look is read), and never throws.
 *
 * The router does not read this value: it asks the adapter (BuypinHealth.health) in process.
 */
@Injectable()
export class AdapterHealthPublisher implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(AdapterHealthPublisher.name);
  private timer: NodeJS.Timeout | null = null;
  private writing: Promise<void> | null = null;
  private failing = false;
  private stopped = false;

  constructor(
    private readonly redis: RedisService,
    private readonly buypin: BuypinHealth,
    @Inject(FULFILL_ADAPTERS) private readonly adapters: AdapterRegistry,
    @Inject(WORKER_CONFIG) private readonly config: PublisherConfig,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.publish(), ADAPTER_HEALTH_PUBLISH_EVERY_MS);
    this.timer.unref();
    // The boot look (BuypinHealth) is already under way: publish its answer, not "no answer yet".
    void this.buypin.settled().then(() => this.publish());
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.writing;
  }

  /** One write; a write while another is pending joins it. Never rejects. */
  publish(nowMs: number = Date.now()): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.writing ??= this.write(nowMs).finally(() => {
      this.writing = null;
    });
    return this.writing;
  }

  private mode(): AdapterMode {
    if (this.config.FULFILLMENT_DRY_RUN) return 'off';
    return this.config.BUYPIN?.mode ?? 'off';
  }

  // Everything inside the try: a bug in judging or encoding must not reject publish() (an unhandled
  // rejection from the timer). Nothing is written then, and the last value runs out with its TTL.
  private async write(nowMs: number): Promise<void> {
    try {
      const mode = this.mode();
      const { health, reason } = buypinPublication({
        mode,
        routed: this.adapters.has(BUYPIN_ADAPTER),
        watch: this.buypin.status(nowMs),
      });
      const value = encodeAdapterHealth({ health, reason, mode, checkedAtMs: nowMs });
      await this.redis.client.set(
        adapterHealthKey(BUYPIN_ADAPTER),
        value,
        'PX',
        ADAPTER_HEALTH_TTL_MS,
      );
      if (this.failing) this.logger.log('adapter health is published again');
      this.failing = false;
    } catch (error) {
      // Once per failing streak; the name only (a driver message may carry connection details).
      if (!this.failing) {
        const name = error instanceof Error ? error.name : 'unknown error';
        this.logger.warn(`adapter health not published: ${name}`);
      }
      this.failing = true;
    }
  }
}
