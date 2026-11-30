import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  EPISODE_HOUR_MS,
  NOTIFY_QUEUE_OF,
  notifyAdmission,
  notifyJobId,
  notifyJobSchema,
  ownerAlertPriority,
  periodIndex,
  workerRefMatch,
  type NotifyJob,
  type NotifySource,
} from '@repo/shared';
import { UnrecoverableError } from 'bullmq';
import { CLOCK, type Clock } from '../../common/clock/clock';
import { NotifyApiKeysRepository } from './notify-api-keys.repository';
import { rowlessHourlyLimit } from './notify-rowless-caps';
import { NotifyConsumer, type NotifyJobLike, type NotifyOutcome } from './notify.consumer';
import { STALE_VERDICTS, WorkerNotifyGuard, type WorkerJobVerdict } from './notify-worker-guard';

export type { NotifySource } from '@repo/shared';

export type NotifyRouteOutcome =
  NotifyOutcome | 'dropped-api-has-it' | 'dropped-stale' | 'dropped-capped';

/** Does the api's own `notify` queue hold a job with this id, in any state? */
export type ApiNotifyLookup = (jobId: string) => Promise<boolean>;

/** The error a refused worker job fails with (kept in the failed set for a manual retry). */
export class NotifyJobRefusedError extends UnrecoverableError {
  constructor() {
    super('notify job refused');
    this.name = 'NotifyJobRefusedError';
  }
}

const VERDICT_TEXT: Readonly<Record<Exclude<WorkerJobVerdict, 'ok'>, string>> = {
  'bad-ref': 'has a malformed ref',
  'no-subject': 'names a row that does not exist',
  'no-audit': 'has no matching audit row',
  'bad-notice': 'is about a row of the wrong kind',
  'stale-notice': 'is about an event that is too old by now',
  'stale-ref': 'names a period that is not the current one',
};

function kindOf(job: NotifyJob): string {
  return job.kind === 'OWNER_ALERT' ? `OWNER_ALERT/${job.alert}` : job.kind;
}

/**
 * Between the three notify queues and NotifyConsumer (variant E). A job of the api's own queue
 * goes straight to the consumer, never looked up anywhere: a worker cannot claim an id first and
 * silence an api alert. A job of a worker role's queue is rendered only when:
 * - its payload parses (P11-S6 audit L-4);
 * - `notifyAdmission` says so (shared notify-producers.ts): that role really queues the kind and
 *   the id is the id of its data; one the api's queue already holds is dropped quietly and the job
 *   completes, because the api's job does it or did it (the reconciler's audit-effects sweep re-adds
 *   the api's effects by design);
 * - its rows pass WorkerNotifyGuard (refId shape and subject row, current period, audit row, fresh
 *   customer row).
 * A stale job (an event too old by now, a period that is over: a race, a backlog) is a warning and
 * the job completes as `dropped-stale` (CR #3, round 4); its id is not looked at again. One
 * exception (SA M-1, round 5): a late CRITICAL owner alert without a subject row (`listenerStopped`,
 * `foreignChat`, `bankChatAnomaly`... whose refId carries only its hour) is still delivered, with
 * its own text, once per source, kind and api hour (an api-owned `SET NX notify:stale:...`): after
 * a long api outage the owner still learns the listener stopped. A compromised role gains nothing
 * by it: it could send that one alert in the current hour anyway. And a current row-less alert is
 * rendered for at most rowlessHourlyLimit(kind) distinct jobs per source, kind and api hour (item 7,
 * notify-rowless-caps.ts): the rest is a warning and the job completes as `dropped-capped`; alerts
 * about a row are not capped. Both the cap and the late claim hold the job id (round 6), so a retry
 * of a job that was let through is let through again.
 * A refusal is an error log with the kind and the queue only (no ids) and the job FAILS with
 * NotifyJobRefusedError (CR #2, round 3): unrecoverable, so it is not retried, but it stays in the
 * failed set where an operator can look at it and retry it by hand (after a version skew, say).
 * The source goes on to the consumer, which puts a worker's critical alert one outbox tier below
 * the api's own (audit M-1).
 */
@Injectable()
export class NotifyRouter {
  private readonly logger = new Logger('Notify');

  constructor(
    private readonly consumer: NotifyConsumer,
    private readonly guard: WorkerNotifyGuard,
    private readonly apiKeys: NotifyApiKeysRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async handle(
    job: NotifyJobLike,
    source: NotifySource,
    apiHasJob: ApiNotifyLookup,
  ): Promise<NotifyRouteOutcome> {
    if (source === 'api') return this.consumer.handle(job, 'api');
    const queue = NOTIFY_QUEUE_OF[source];
    const parsed = notifyJobSchema.safeParse(job.data);
    if (!parsed.success) return this.refuse(`refused: invalid payload on ${queue}`);
    const kind = kindOf(parsed.data);
    switch (await notifyAdmission(source, job.id, parsed.data, apiHasJob)) {
      case 'render':
        break;
      case 'not-allowed':
        return this.refuse(`refused: ${kind} is never queued on ${queue}`);
      case 'id-mismatch':
        return this.refuse(`refused: ${kind} on ${queue} has a foreign job id`);
      case 'api-has-it':
        this.logger.log(`job=${job.id ?? '?'} outcome=api-has-it queue=${queue}`);
        return 'dropped-api-has-it';
    }
    const verdict = await this.guard.check(parsed.data);
    if (verdict === 'ok') {
      if (await this.overHourlyCap(parsed.data, source)) {
        this.logger.warn(`job=${job.id ?? '?'} outcome=capped queue=${queue} kind=${kind}`);
        return 'dropped-capped';
      }
      return this.consumer.handle(job, source);
    }
    if (STALE_VERDICTS.includes(verdict)) {
      if (await this.lateCriticalPasses(parsed.data, verdict, source)) {
        this.logger.warn(`job=${job.id ?? '?'} outcome=late-critical queue=${queue} kind=${kind}`);
        return this.consumer.handle(job, source);
      }
      // CR #3 (round 4): a real event that is too old by now is a warning, and the job completes.
      this.logger.warn(
        `job=${job.id ?? '?'} outcome=stale queue=${queue} kind=${kind}: ${VERDICT_TEXT[verdict]}`,
      );
      return 'dropped-stale';
    }
    return this.refuse(`refused: ${kind} on ${queue} ${VERDICT_TEXT[verdict]}`);
  }

  /**
   * Round 5 (item 7), round 6: a row-less owner alert whose source and kind already let
   * rowlessHourlyLimit(kind) OTHER jobs through in this api hour (an api-owned set of job ids,
   * `notify:cap:*`). The job id is notifyJobId(data): admission has checked the BullMQ id equals it.
   * Alerts about a row, customer notices and a late critical alert (its own claim) are not counted.
   */
  private async overHourlyCap(data: NotifyJob, source: NotifySource): Promise<boolean> {
    if (data.kind !== 'OWNER_ALERT' || workerRefMatch(data)?.subject !== null) return false;
    const hour = periodIndex(this.clock.now().getTime(), EPISODE_HOUR_MS);
    const limit = rowlessHourlyLimit(data.alert);
    return !(await this.apiKeys.admitRowlessAlert(
      source,
      data.alert,
      hour,
      notifyJobId(data),
      limit,
    ));
  }

  /**
   * SA M-1 (round 5): a late row-less critical alert, the one job of its source and kind this hour
   * (the same job again on a retry, round 6).
   */
  private async lateCriticalPasses(
    data: NotifyJob,
    verdict: WorkerJobVerdict,
    source: NotifySource,
  ): Promise<boolean> {
    if (verdict !== 'stale-ref' || data.kind !== 'OWNER_ALERT') return false;
    if (ownerAlertPriority(data.alert, source) === 'normal') return false;
    if (workerRefMatch(data)?.subject !== null) return false;
    const hour = periodIndex(this.clock.now().getTime(), EPISODE_HOUR_MS);
    return this.apiKeys.claimStaleAlert(source, data.alert, hour, notifyJobId(data));
  }

  private refuse(line: string): never {
    this.logger.error(line);
    throw new NotifyJobRefusedError();
  }
}
