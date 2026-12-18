import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import {
  BUYPIN_ADAPTER,
  supplierDownRef,
  supplierLowBalanceRef,
  supplierTariffRef,
  type AdapterHealth,
  type AdapterHealthReason,
  type SupplierAlertKind,
} from '@repo/shared';
import { WORKER_CONFIG, type WorkerConfig } from '../../config/config.module';
import { BuypinAlerts } from './buypin-alerts';
import type { BuypinClient } from './buypin-client';
import { BuypinFunds } from './buypin-funds';
import { BuypinError, type BuypinErrorCode } from './buypin-http';
import { BuypinRefusals } from './buypin-refusals';
import { accountVerdict, failureCause, type BuypinVerdict } from './buypin-verdict';

/** The worker's one BuyPin client, or null: off or a dry run, and nothing is ever requested. */
export const BUYPIN_CLIENT = Symbol('BUYPIN_CLIENT');

export const BUYPIN_LOOK_EVERY_MS = 5 * 60_000;
/** A good look older than this says nothing any more (the Fragment rule: three periods). */
export const BUYPIN_LOOK_MAX_AGE_MS = 3 * BUYPIN_LOOK_EVERY_MS;
/** The same cause is told at most once in this long, whether it lasted or came back. */
export const BUYPIN_ALERT_REPEAT_MS = 6 * 60 * 60_000;
/** An order that does not fit asks for the balance again at most once in this long (READ budget). */
export const BUYPIN_FUNDS_LOOK_EVERY_MS = 2 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** How the one purchase of an order ended (buypin-orders.ts). */
export type PurchaseEnd =
  | { readonly kind: 'CREATED' }
  | { readonly kind: 'REFUSED' | 'UNKNOWN'; readonly code: BuypinErrorCode };

const NOTHING: BuypinVerdict = { down: [], lowBalance: false, expiring: [] };

/** What the watch says now, and why it is not OK (a code; never the balance). */
export interface BuypinStatus {
  readonly health: AdapterHealth;
  readonly reason: AdapterHealthReason | null;
}

/**
 * The BuyPin account watch (D-108 (7)): every few minutes one `GET /me` says whether our plans run
 * and the balance is above BUYPIN_MIN_BALANCE_MICRO_USDT, and the owner is told what is wrong.
 * `health()` is fail closed: OK only while the newest certain answer is a good one and is fresh, and
 * while our purchases do not keep failing (buypin-refusals.ts). It also answers whether the
 * balance covers one more order (buypin-funds.ts). The balance and the key are never logged.
 */
@Injectable()
export class BuypinHealth implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(BuypinHealth.name);
  private timer: NodeJS.Timeout | null = null;
  private inflight: Promise<AdapterHealth> | null = null;
  /** When the newest certain answer came, and whether it was good; `at` starts at boot. */
  private state = { at: Date.now(), good: false };
  /** Why the newest certain answer was not good; null: it was, or none came yet. */
  private cause: AdapterHealthReason | null = null;
  /** Cause -> when it was last queued. Kept after a good look, so a flapping cause is not spam. */
  private readonly told = new Map<string, number>();
  private readonly funds = new BuypinFunds();
  private readonly refusals = new BuypinRefusals();
  private fundsLookAtMs = Number.NEGATIVE_INFINITY;
  private telling: Promise<void> = Promise.resolve();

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
    await Promise.all([this.inflight, this.telling]);
  }

  health(nowMs: number = Date.now()): AdapterHealth {
    const ageMs = nowMs - this.state.at;
    const fresh = ageMs >= 0 && ageMs <= BUYPIN_LOOK_MAX_AGE_MS;
    const open = this.client !== null && !this.refusals.paused(nowMs);
    return open && this.state.good && fresh ? 'OK' : 'DOWN';
  }

  /** `health()` with its reason, for the published `adapter:health:BUYPIN` (adapter-health). */
  status(nowMs: number = Date.now()): BuypinStatus {
    const health = this.health(nowMs);
    if (health === 'OK') return { health, reason: null };
    const ageMs = nowMs - this.state.at;
    let reason: AdapterHealthReason;
    if (this.client === null) reason = 'OFF';
    else if (this.refusals.paused(nowMs)) reason = 'PAUSED';
    else if (ageMs < 0 || ageMs > BUYPIN_LOOK_MAX_AGE_MS) reason = 'UNREACHABLE';
    else reason = this.cause ?? 'NO_ANSWER';
    return { health, reason };
  }

  /** The look under way (the boot look), or nothing; never rejects. Makes no request itself. */
  settled(): Promise<unknown> {
    return this.inflight ?? Promise.resolve();
  }

  /**
   * Whether the balance covers a purchase of this cost. A balance that does not is read once more
   * (it may have been topped up), but not again for BUYPIN_FUNDS_LOOK_EVERY_MS: the job's retries
   * must not use up the requests of the price sync. Still short: the owner is told.
   */
  async covers(costMicroUsdt: bigint, nowMs: number = Date.now()): Promise<boolean> {
    if (this.funds.covers(costMicroUsdt)) return true;
    if (Math.abs(nowMs - this.fundsLookAtMs) >= BUYPIN_FUNDS_LOOK_EVERY_MS) {
      this.fundsLookAtMs = nowMs;
      await this.look(nowMs);
    }
    if (this.funds.covers(costMicroUsdt)) return true;
    if (this.funds.known) this.tellSoon({ ...NOTHING, lowBalance: true }, nowMs);
    return false;
  }

  /** What is known now, without a request: the reconciler keeps an order it would only hold again. */
  affords(costMicroUsdt: bigint): boolean {
    return this.funds.covers(costMicroUsdt);
  }

  /**
   * A purchase of this customer's order is about to leave; the returned function must be told how it
   * ended. Only CREATED is a success: anything else counts towards the pause (buypin-refusals.ts).
   */
  buying(costMicroUsdt: bigint, userId: string): (end: PurchaseEnd, nowMs?: number) => void {
    const ended = this.funds.spending(costMicroUsdt);
    return (end, nowMs = Date.now()) => {
      ended(end.kind === 'REFUSED' ? 'REFUSED' : 'CHARGED', nowMs);
      if (end.kind === 'CREATED') return this.refusals.sold();
      const keyRefused = end.kind === 'REFUSED' && end.code === 'AUTH';
      const cause = this.refusals.failed(keyRefused, userId, nowMs);
      if (cause !== null) {
        this.logger.error(`buypin does not sell to us (${end.code}): no new order for a while`);
        this.tellSoon({ ...NOTHING, down: [cause] }, nowMs);
      }
      // The plan, the key or the balance may be the reason: the next order should not find out too.
      void this.look(nowMs);
    };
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
      const account = await client.account();
      this.funds.seen(account.balanceMicroUsdt, nowMs);
      verdict = accountVerdict(account, minimum, nowMs);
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
    this.cause = verdict.down[0] ?? (verdict.lowBalance ? 'LOW_BALANCE' : null);
    await this.tell(verdict, nowMs);
    return this.health(nowMs);
  }

  /** In the background: a paid order does not wait for the alert queue. */
  private tellSoon(verdict: BuypinVerdict, nowMs: number): void {
    this.telling = this.telling.then(() => this.tell(verdict, nowMs));
  }

  private async tell(verdict: BuypinVerdict, nowMs: number): Promise<void> {
    type Due = readonly [key: string, alert: SupplierAlertKind, refId: string, everyMs?: number];
    const due: Due[] = [
      ...verdict.down.map(
        (cause) =>
          [cause, 'supplierAdapterDown', supplierDownRef(BUYPIN_ADAPTER, cause, nowMs)] as const,
      ),
      ...verdict.expiring.map((plan) => {
        const refId = supplierTariffRef(BUYPIN_ADAPTER, plan, nowMs);
        // One a day: the day is in the key, so a new day is a new alert.
        return [refId, 'supplierTariffExpiring', refId, DAY_MS] as const;
      }),
    ];
    if (verdict.lowBalance) {
      due.push(['BALANCE', 'supplierLowBalance', supplierLowBalanceRef(BUYPIN_ADAPTER, nowMs)]);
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
