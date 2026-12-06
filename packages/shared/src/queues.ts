// BullMQ queue names, docs/02-ARCHITECTURE.md "Navbatlar". A typo in a queue name silently
// strands jobs, so producers (api) and consumers (worker) both import these.
export const QUEUES = {
  FULFILL_ORDER: 'fulfill-order',
  VALIDATE_RECIPIENT: 'validate-recipient',
  PRICE_SYNC: 'price-sync',
  FRAGMENT_KEEPALIVE: 'fragment-keepalive',
  RECONCILE: 'reconcile',
  TG_OUTBOX: 'tg-outbox',
  PAYMENT_RECONCILE: 'payment-reconcile',
  BANK_MESSAGE: 'bank-message',
  CARD_LIMIT: 'card-limit',
  TOPUP_EXPIRE: 'topup-expire',
  // Worker -> api notices, one queue per producer (P11-S6, Q2 = B): the api's own `notify`, and
  // one per worker role, so under the Redis ACL a role can never delete or complete another
  // producer's jobs (the api's workerDown / bankfeedDown alerts above all). The api consumes all
  // three (NotifyWorker); a worker queue's job is checked first (notify-producers.ts).
  NOTIFY: 'notify',
  NOTIFY_FULFILLMENT: 'notify-fulfillment',
  NOTIFY_BANKFEED: 'notify-bankfeed',
} as const;

export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export const QUEUE_NAMES: readonly QueueName[] = Object.values(QUEUES);

/** The three processes that open queues: the api and the two worker containers (D-76). */
export const QUEUE_PROCESSES = ['api', 'fulfillment', 'bankfeed'] as const;
export type QueueProcess = (typeof QUEUE_PROCESSES)[number];

export interface ProcessQueues {
  /** Queues this process adds jobs to (or reads jobs of, like the api's queueStuck watchdog). */
  readonly produces: readonly QueueName[];
  /** Queues this process runs a BullMQ Worker on (or sweeps, like recipient-job-sweeper). */
  readonly consumes: readonly QueueName[];
}

/**
 * Which process opens which queue (P11-S6; docs/02 "Navbatlar"). Opening a BullMQ `Queue` writes
 * `bull:<name>:meta` (bullmq queue.js), so under the per-role Redis ACL a process may register
 * ONLY these: the QueueModules register `queuesOfProcess` and nothing else, and an
 * `@InjectQueue` of any other queue stops the Nest boot (no provider). Evidence per entry is in
 * docs/02; the wiring tests check the graph of each role against this map.
 */
export const QUEUES_BY_PROCESS: Readonly<Record<QueueProcess, ProcessQueues>> = {
  api: {
    produces: [QUEUES.FULFILL_ORDER, QUEUES.VALIDATE_RECIPIENT, QUEUES.NOTIFY, QUEUES.TG_OUTBOX],
    consumes: [QUEUES.NOTIFY, QUEUES.NOTIFY_FULFILLMENT, QUEUES.NOTIFY_BANKFEED, QUEUES.TG_OUTBOX],
  },
  fulfillment: {
    produces: [
      QUEUES.FULFILL_ORDER,
      QUEUES.PRICE_SYNC,
      QUEUES.FRAGMENT_KEEPALIVE,
      QUEUES.RECONCILE,
      QUEUES.NOTIFY_FULFILLMENT,
    ],
    consumes: [
      QUEUES.PRICE_SYNC,
      QUEUES.FULFILL_ORDER,
      QUEUES.VALIDATE_RECIPIENT,
      QUEUES.FRAGMENT_KEEPALIVE,
      QUEUES.RECONCILE,
    ],
  },
  bankfeed: {
    produces: [
      QUEUES.BANK_MESSAGE,
      QUEUES.CARD_LIMIT,
      QUEUES.TOPUP_EXPIRE,
      QUEUES.PAYMENT_RECONCILE,
      QUEUES.NOTIFY_BANKFEED,
    ],
    consumes: [
      QUEUES.BANK_MESSAGE,
      QUEUES.CARD_LIMIT,
      QUEUES.TOPUP_EXPIRE,
      QUEUES.PAYMENT_RECONCILE,
    ],
  },
};

// First occurrence wins, so a list keeps the order it is written in (the boot log line, D-76).
function unique(names: readonly QueueName[]): readonly QueueName[] {
  return names.filter((name, index) => names.indexOf(name) === index);
}

/** Every queue one process registers (produces, then the consumed ones not produced). */
export function queuesOfProcess(process: QueueProcess): readonly QueueName[] {
  const { produces, consumes } = QUEUES_BY_PROCESS[process];
  return unique([...produces, ...consumes]);
}

/** The processes a WORKER_ROLE value runs: `all` (dev/test) is both worker containers in one. */
export function processesOfWorkerRole(
  role: 'fulfillment' | 'bankfeed' | 'all',
): readonly Exclude<QueueProcess, 'api'>[] {
  return role === 'all' ? ['fulfillment', 'bankfeed'] : [role];
}

/** The queues a worker role registers: its process's, or the union of both for `all`. */
export function queuesOfWorkerRole(role: 'fulfillment' | 'bankfeed' | 'all'): readonly QueueName[] {
  return unique(processesOfWorkerRole(role).flatMap((p) => queuesOfProcess(p)));
}

/** The queues a worker role consumes (runs processors on), in the order of the map. */
export function consumedByWorkerRole(
  role: 'fulfillment' | 'bankfeed' | 'all',
): readonly QueueName[] {
  return unique(processesOfWorkerRole(role).flatMap((p) => QUEUES_BY_PROCESS[p].consumes));
}

// Structurally a subset of BullMQ's DefaultJobOptions, kept here (not in bullmq types) so this
// package stays dependency-free and both apps apply the very same values: default job options
// are applied by whichever side calls `queue.add`, and both api and worker add jobs.
export interface QueueJobDefaults {
  readonly attempts: number;
  readonly backoff: { readonly type: 'exponential'; readonly delay: number };
  // Bounded retention: unbounded completed/failed sets grow Redis memory without limit.
  readonly removeOnComplete: { readonly age: number; readonly count: number };
  readonly removeOnFail: { readonly age: number; readonly count: number };
}

const HOUR_SEC = 60 * 60;
const DAY_SEC = 24 * HOUR_SEC;

/**
 * How long a finished `notify` job is kept, and so how long its job id (`topup-<paymentId>`,
 * `alert-<kind>-<refId>`) deduplicates a repeated add. The worker re-derives notifications from
 * a stored outcome on every replay; it adds them only while the outcome is younger than this
 * (BankFeedEffects), so a replay can never tell a user or the owner the same thing twice.
 * The jobs carry ids only (notify.ts), so keeping them long holds no amounts or text in Redis.
 */
export const NOTIFY_DEDUPE_SEC = 30 * DAY_SEC;

/**
 * Seconds a finished validate-recipient job (input and answer, both personal data) is kept, at
 * least: BullMQ removes old finished jobs lazily (when a later job finishes), so the worker also
 * sweeps the queue every 30 s (phase 5 S3b, recipient-job-sweeper.ts): a finished job lives at
 * most ~90 s (60 + 30). The API's job id carries a 60 s time bucket (RECIPIENT_CHECK_REUSE_MS),
 * so a job id is not asked for again once its bucket is over.
 */
export const RECIPIENT_CHECK_RETENTION_SEC = 60;

/**
 * Upper bound of a queue's events stream (BullMQ trims with XADD MAXLEN ~, so a little more may
 * stay). The default is 10 000 events. validate-recipient's `completed` event carries the answer
 * (display name, provider handle), so its stream is kept short: about 5-6 events per job means the
 * last ~100 lookups, while the API's QueueEvents reads the stream live and never needs history.
 * BullMQ stores this in the queue's meta hash (`opts.maxLenEvents`) and every `Queue` instance
 * writes it when it opens, so the api and the worker must register the queue with the same value:
 * use queueStreamOptions() in both QueueModules.
 */
export const QUEUE_EVENTS_MAX_LEN: Readonly<Partial<Record<QueueName, number>>> = {
  [QUEUES.VALIDATE_RECIPIENT]: 500,
};

/** `streams` registration option of a queue (structurally BullMQ's QueueOptions.streams). */
export function queueStreamOptions(name: QueueName): {
  readonly streams?: { readonly events: { readonly maxLen: number } };
} {
  const maxLen = QUEUE_EVENTS_MAX_LEN[name];
  return maxLen === undefined ? {} : { streams: { events: { maxLen } } };
}

// Cron-driven jobs: the next tick is the retry, so a failure is not re-run on its own.
const CRON_DEFAULTS: QueueJobDefaults = {
  attempts: 1,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: { age: DAY_SEC, count: 100 },
  removeOnFail: { age: 7 * DAY_SEC, count: 500 },
};

// The three notify queues' policy (see QUEUE_JOB_DEFAULTS[NOTIFY]).
const NOTIFY_DEFAULTS: QueueJobDefaults = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2_000 },
  removeOnComplete: { age: NOTIFY_DEDUPE_SEC, count: 200_000 },
  removeOnFail: { age: 7 * DAY_SEC, count: 5_000 },
};

/**
 * Per-queue defaults (docs/02-ARCHITECTURE.md "Navbatlar"; delays in ms, ages in seconds).
 *
 * fulfill-order: 5 attempts, 5 s base (5/10/20/40 s). A retry is only safe because the
 * processor (phase 5) reconciles any existing FulfillmentAttempt before sending and turns an
 * unknown outcome into NEEDS_REVIEW instead of throwing — never a second payment.
 *
 * Enqueue with `jobId = orderId` ONLY through the shared enqueue path (`decideEnqueue` in
 * job-enqueue.ts, used by the API's FulfillOrderEnqueuer): BullMQ drops an `add()` whose id still
 * exists in any state, and finished jobs are retained 7 days (completed) / 30 days (failed), so a
 * plain `queue.add` would lose a legitimate second enqueue (HELD → QUEUED, admin retry). The
 * order lock and status re-check in the processor are the real double-spend guard.
 */
export const QUEUE_JOB_DEFAULTS: Readonly<Record<QueueName, QueueJobDefaults>> = {
  [QUEUES.FULFILL_ORDER]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 5_000 },
    removeOnComplete: { age: 7 * DAY_SEC, count: 10_000 },
    removeOnFail: { age: 30 * DAY_SEC, count: 10_000 },
  },
  // One attempt: the worker never throws for a provider problem (it answers UNAVAILABLE) and only
  // throws UnrecoverableError for a malformed job, so a retry could only repeat a provider call
  // for a question the API may have stopped waiting for (10 s). The user's next tap is the retry.
  // A crashed worker's job comes back through BullMQ's stalled check, not through attempts.
  // Finished jobs: RECIPIENT_CHECK_RETENTION_SEC, completed and failed alike (personal data).
  [QUEUES.VALIDATE_RECIPIENT]: {
    attempts: 1,
    backoff: { type: 'exponential', delay: 1_000 },
    removeOnComplete: { age: RECIPIENT_CHECK_RETENTION_SEC, count: 1_000 },
    removeOnFail: { age: RECIPIENT_CHECK_RETENTION_SEC, count: 1_000 },
  },
  [QUEUES.PRICE_SYNC]: CRON_DEFAULTS,
  [QUEUES.FRAGMENT_KEEPALIVE]: CRON_DEFAULTS,
  [QUEUES.RECONCILE]: CRON_DEFAULTS,
  // The daily reconciliation retries twice (a re-run only re-reads and writes another audit
  // row); after the last failure the owner gets `reconcileFailed` (docs/05 §10).
  [QUEUES.PAYMENT_RECONCILE]: { ...CRON_DEFAULTS, attempts: 3 },
  [QUEUES.TOPUP_EXPIRE]: CRON_DEFAULTS,
  // One job per stored bank message (jobId `bm-<id>`), consumed by the worker with
  // concurrency 1 so the balance chain is checked in message order. A retry is safe: the
  // processor first looks for the message's BankMessageOutcome and does nothing if it exists.
  // Failed jobs are kept longest: a stuck message is a possibly unpaid customer.
  [QUEUES.BANK_MESSAGE]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { age: 3 * DAY_SEC, count: 10_000 },
    removeOnFail: { age: 30 * DAY_SEC, count: 10_000 },
  },
  // One job per received CREDIT on a card (jobId `cl-<bankMessageId>`), added after the message's
  // decision committed: the card-limit check (80 % / FULL, docs/05 §2) under the card lock. Its
  // own attempts, so a busy card (55P03) never costs the message's alerts or attempts; after the
  // last one the owner gets `limitCheckFailed`. Re-running it is safe (FULL is a state, the
  // alert ids are stable).
  [QUEUES.CARD_LIMIT]: {
    attempts: 8,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { age: 3 * DAY_SEC, count: 10_000 },
    removeOnFail: { age: 30 * DAY_SEC, count: 10_000 },
  },
  // Worker -> api: "tell this user / the owner something happened" (notify.ts). The api renders
  // the text and hands it to tg-outbox, so the worker never holds the bot token. Completed jobs
  // stay NOTIFY_DEDUPE_SEC (ids only) with a count far above the expected volume, so the age,
  // not the count, decides when an id stops deduplicating.
  // The worker roles' notify queues keep the same policy: their retained ids dedupe a repeated add
  // of the same producer, and the api keeps its own ids long enough for the cross-queue check.
  [QUEUES.NOTIFY]: NOTIFY_DEFAULTS,
  [QUEUES.NOTIFY_FULFILLMENT]: NOTIFY_DEFAULTS,
  [QUEUES.NOTIFY_BANKFEED]: NOTIFY_DEFAULTS,
  // Telegram 429s are handled by the processor with `retry_after`; these attempts cover
  // transient network errors only. Kept short on purpose, completed AND failed: these jobs hold
  // the rendered text (amounts, balances) and the chat id. Deduplication of top-up and alert messages is the notify job's
  // (NOTIFY_DEDUPE_SEC); a top-up's outbox id equals the notify id as a second line, an owner
  // alert's is the notify id plus the recipient's chat id (D-53: one message per partner).
  [QUEUES.TG_OUTBOX]: {
    attempts: 5,
    backoff: { type: 'exponential', delay: 2_000 },
    removeOnComplete: { age: DAY_SEC, count: 1_000 },
    // Failed ones too (a 403 / 400 keeps the text and the chat id): one day, not a week (N4).
    removeOnFail: { age: DAY_SEC, count: 5_000 },
  },
};
