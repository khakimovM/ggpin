import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  supplierDownRef,
  supplierLowBalanceRef,
  supplierTariffRef,
  type AdapterHealth,
  type SupplierAlertKind,
} from '@repo/shared';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/config.module';
import { BuypinAlerts } from './buypin-alerts';
import type { BuypinClient } from './buypin-client';
import { BuypinError } from './buypin-http';
import { accountVerdict, failureCause, type BuypinVerdict } from './buypin-verdict';

/** The worker's one BuyPin client, or null: off or a dry run, and nothing is ever requested. */
export const BUYPIN_CLIENT = Symbol('BUYPIN_CLIENT');

export const BUYPIN_LOOK_EVERY_MS = 5 * 60_000;
/** A good look older than this says nothing any more (the Fragment rule: three periods). */
export const BUYPIN_LOOK_MAX_AGE_MS = 3 * BUYPIN_LOOK_EVERY_MS;
/** The same cause is told at most once in this long, whether it lasted or came back. */
export const BUYPIN_ALERT_REPEAT_MS = 6 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

const NOTHING: BuypinVerdict = { down: [], lowBalance: false, expiring: [] };

/**
 * The BuyPin account watch (D-108 (7)): every few minutes one `GET /me` says whether our plans run
 * and the balance is above BUYPIN_MIN_BALANCE_MICRO_USDT, and the owner is told what is wrong.
 * `health()` is fail closed: OK only while the newest certain answer is a good one and is fresh. The
 * balance and the key are never logged.
 */
@Injectable()
export class BuypinHealth implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BuypinHealth.name);
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<AdapterHealth> | null = null;
  /** When the newest certain answer came, and whether it was good; `at` starts at boot. */
  private state = { at: Date.now(), good: false };
  /** Cause -> when it was last queued. Kept after a good look, so a flapping cause is not spam. */
  private readonly told = new Map<string, number>();

  constructor(
    @Inject(BUYPIN_CLIENT) private readonly client: Pick<BuypinClient, 'account'> | null,
    private readonly alerts: BuypinAlerts,
    @Inject(WORKER_CONFIG) private readonly config: Pick<WorkerConfig, 'BUYPIN'>,
  ) {}

  onApplicationBootstrap(): void {
    if (this.client === null) return;
    this.logger.log(`buypin: ${this.config.BUYPIN?.mode ?? 'off'}, account watch started`);
    this.timer = setInterval(() => void this.look(), BUYPIN_LOOK_EVERY_MS);
    this.timer.unref();
    void this.look();
  }

  async onModuleDestroy(): Promise<void> {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    await this.inflight;
  }

  health(nowMs: number = Date.now()): AdapterHealth {
    const ageMs = nowMs - this.state.at;
    const fresh = ageMs >= 0 && ageMs <= BUYPIN_LOOK_MAX_AGE_MS;
    return this.client !== null && this.state.good && fresh ? 'OK' : 'DOWN';
  }

  /** One look; a look while another runs joins it. Never throws. */
  look(nowMs: number = Date.now()): Promise<AdapterHealth> {
    const { client } = this;
    if (client === null) return Promise.resolve('DOWN');
    this.inflight ??= this.read(client, nowMs).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async read(client: Pick<BuypinClient, 'account'>, nowMs: number): Promise<AdapterHealth> {
    let verdict: BuypinVerdict;
    try {
      const minimum = this.config.BUYPIN?.minBalanceMicroUsdt ?? null;
      verdict = accountVerdict(await client.account(), minimum, nowMs);
    } catch (error) {
      const code = error instanceof BuypinError ? error.code : 'UNEXPECTED';
      this.logger.warn(`buypin account look failed: ${code}`);
      const cause = failureCause(error);
      if (cause === null) {
        const silentMs = nowMs - this.state.at;
        // Still inside the window of the last certain answer: nothing new is known.
        if (silentMs >= 0 && silentMs <= BUYPIN_LOOK_MAX_AGE_MS) return this.health(nowMs);
        await this.tell({ ...NOTHING, down: ['UNREACHABLE'] }, nowMs);
        return this.health(nowMs);
      }
      verdict = { ...NOTHING, down: [cause] };
    }
    const good = verdict.down.length === 0 && !verdict.lowBalance;
    if (good !== this.state.good) this.logger.log(`buypin is ${good ? 'OK' : 'DOWN'}`);
    this.state = { at: nowMs, good };
    await this.tell(verdict, nowMs);
    return this.health(nowMs);
  }

  private async tell(verdict: BuypinVerdict, nowMs: number): Promise<void> {
    type Due = readonly [key: string, alert: SupplierAlertKind, refId: string, everyMs?: number];
    const due: Due[] = [
      ...verdict.down.map(
        (cause) => [cause, 'supplierAdapterDown', supplierDownRef('BUYPIN', cause, nowMs)] as const,
      ),
      ...verdict.expiring.map((plan) => {
        const refId = supplierTariffRef('BUYPIN', plan, nowMs);
        // One a day: the day is in the key, so a new day is a new alert.
        return [refId, 'supplierTariffExpiring', refId, DAY_MS] as const;
      }),
    ];
    if (verdict.lowBalance) {
      due.push(['BALANCE', 'supplierLowBalance', supplierLowBalanceRef('BUYPIN', nowMs)]);
    }
    // Entries too old to keep anything quiet (a day's plan alert among them) are dropped.
    for (const [key, at] of this.told) {
      if (Math.abs(nowMs - at) >= DAY_MS) this.told.delete(key);
    }
    for (const [key, alert, refId, everyMs = BUYPIN_ALERT_REPEAT_MS] of due) {
      const before = this.told.get(key);
      if (before !== undefined && Math.abs(nowMs - before) < everyMs) continue;
      if (await this.alerts.raise(alert, refId)) this.told.set(key, nowMs);
    }
  }
}
