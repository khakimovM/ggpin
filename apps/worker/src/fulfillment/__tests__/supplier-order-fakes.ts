import type { SupplierStatusProof } from '@repo/shared';
import type { PrepareContext, SendResult } from '../../adapters/fulfillment-adapter';
import type {
  KnownSupplierOrder,
  SupplierConfirmCall,
  SupplierConfirmResult,
  SupplierLookupQuery,
  SupplierLookupResult,
  SupplierOrderAdapter,
} from '../../adapters/supplier-orders';
import type { AdapterRouter } from '../adapter-router';
import type { AttemptRow, AttemptsRepository } from '../attempts.repository';
import type { RefundEffects } from '../fulfill-refund-effects';
import type { FulfillReviewer } from '../fulfill-review';
import { FulfillSupplierOrderRunner } from '../fulfill-supplier-order.runner';
import type { FulfillTiming } from '../fulfill-tokens';
import type { FulfillmentNotifier } from '../fulfillment-notifier';
import { SupplierOrderSettler } from '../supplier-order-settler';
import type {
  BindResult,
  SendAnswerNote,
  SupplierOrdersRepository,
} from '../supplier-orders.repository';
import { SupplierPause } from '../supplier-pause';

// The real runner and settler of a supplier order (D-108) over fakes of the database and of one
// supplier: what is asked, how often, and what is written. The SQL side has its own e2e suite.

export const ORDER = 'cm9orderid000000000000001';
export const REF = `buy-${ORDER}`;
const DB_NOW = new Date('2026-12-15T10:00:00.000Z');

export const TIMING: FulfillTiming = {
  pollMs: 1,
  confirmTimeoutMs: 1_000,
  orderLockTtlMs: 1,
  settleBusyPauseMs: 1,
  supplierConfirmTimeoutMs: 2_700_000,
  supplierInlineWaitMs: 0,
  supplierLookupSettleMs: 120_000,
  supplierReadPauseMs: 0,
};

export const context: PrepareContext = {
  orderId: ORDER,
  userId: 'cm9user',
  attemptNo: 1,
  product: { id: 'p', slug: 'pubg' },
  sku: { id: 's', quantity: 60, supplierSku: 'pubg/60' },
  recipient: { fields: { playerId: '5123456789' }, providerRef: 'BUYPIN:5123456789' },
};

export const prepared = {
  adapter: 'SUP',
  costCurrency: 'USDT' as const,
  costMinor: 900_000n,
  request: {},
  externalRef: REF,
};

export const attempt = (over: Partial<AttemptRow> = {}): AttemptRow => ({
  id: 'att-1',
  attemptNo: 1,
  adapter: 'SUP',
  status: 'SENDING',
  externalRef: REF,
  supplierOrderId: null,
  request: {},
  response: null,
  error: null,
  createdAt: DB_NOW,
  ...over,
});

export interface Script {
  send?: () => Promise<SendResult>;
  /** Gets the id that was asked about, and our order. */
  confirm?: (supplierOrderId: string, orderId: string) => Promise<SupplierConfirmResult>;
  /** `null`: the adapter has no lookup at all. */
  lookup?: (() => Promise<SupplierLookupResult>) | null;
  ageMs?: number;
  bind?: () => Promise<BindResult>;
  taken?: readonly string[];
  rival?: boolean;
  known?: readonly KnownSupplierOrder[];
  refund?: () => Promise<unknown>;
  noteSendAnswer?: () => Promise<void>;
  timing?: Partial<FulfillTiming>;
}

type Confirm = NonNullable<Script['confirm']>;
export const pending: Confirm = (supplierOrderId) =>
  Promise.resolve({ status: 'PENDING', supplierOrderId });
export const delivered: Confirm = (supplierOrderId) =>
  Promise.resolve({ status: 'DELIVERED', supplierOrderId });
export const failed: Confirm = (supplierOrderId) =>
  Promise.resolve({ status: 'NOT_DELIVERED', supplierStatus: 'FAILED', supplierOrderId });

export const sent = (supplierOrderId?: string): Promise<SendResult> =>
  Promise.resolve({
    status: 'SENT',
    externalRef: REF,
    ...(supplierOrderId === undefined ? {} : { supplierOrderId }),
  });
export const found = (...supplierOrderIds: string[]) =>
  Promise.resolve({ status: 'FOUND' as const, supplierOrderIds });

export function setup(script: Script = {}) {
  const send = jest.fn(script.send ?? (() => sent('ORD-1')));
  const confirm = jest.fn((asked: PrepareContext, _ref: string, call: SupplierConfirmCall) =>
    (script.confirm ?? pending)(call.supplierOrderId, asked.orderId),
  );
  const lookup = jest.fn((_query: SupplierLookupQuery) => (script.lookup ?? (() => found()))());
  const adapter: SupplierOrderAdapter = {
    code: 'SUP',
    costCurrency: 'USDT',
    supplierOrders: { prepareTimeoutMs: 50, sendTimeoutMs: 50, readTimeoutMs: 50 },
    validateRecipient: () => Promise.reject(new Error('not used')),
    quote: () => Promise.reject(new Error('not used')),
    prepare: () => Promise.reject(new Error('not used')),
    getBalance: () => Promise.reject(new Error('not used')),
    health: () => Promise.resolve('OK'),
    send,
    confirm,
    ...(script.lookup === null ? {} : { lookup }),
  };
  const deliver = jest.fn((..._args: unknown[]) => Promise.resolve(true));
  const bind = jest.fn((..._args: unknown[]) =>
    (script.bind ?? (() => Promise.resolve<BindResult>('BOUND')))(),
  );
  const refund = jest.fn((_orderId: string, _proof: SupplierStatusProof, _response: unknown) =>
    (
      script.refund ??
      (() => Promise.resolve({ outcome: 'REFUNDED', userId: 'cm9user', refundTiyin: 1n }))
    )(),
  );
  const noteSendAnswer = jest.fn((_order: string, _attempt: string, _answer: SendAnswerNote) =>
    (script.noteSendAnswer ?? (() => Promise.resolve()))(),
  );
  const review = jest.fn((..._args: unknown[]) => Promise.resolve(true));
  const notify = jest.fn((..._args: unknown[]) => Promise.resolve());
  const afterRefund = jest.fn((..._args: unknown[]) => Promise.resolve());
  const attempts = {
    ageMs: () => Promise.resolve(script.ageMs ?? 1_000),
    list: () => Promise.resolve([attempt({ response: { send: 'SENT' } })]),
    deliver,
  } as unknown as AttemptsRepository;
  const orders = {
    databaseNow: () => Promise.resolve(DB_NOW),
    takenIds: () => Promise.resolve(new Set(script.taken ?? [])),
    hasRival: () => Promise.resolve(script.rival ?? false),
    knownOrders: () => Promise.resolve(script.known ?? []),
    bind,
    refund,
    noteSendAnswer,
  } as unknown as SupplierOrdersRepository;
  const reviewer = { review } as unknown as FulfillReviewer;
  const settler = new SupplierOrderSettler(
    attempts,
    orders,
    { send: notify } as unknown as FulfillmentNotifier,
    reviewer,
    { afterRefund } as unknown as RefundEffects,
  );
  const timing = { ...TIMING, ...script.timing };
  const pause = new SupplierPause(timing);
  const forgetHealth = jest.fn((_code: string) => undefined);
  const router = { forgetHealth } as unknown as AdapterRouter;
  const runner = new FulfillSupplierOrderRunner(
    attempts,
    orders,
    settler,
    reviewer,
    pause,
    router,
    timing,
  );
  return {
    runner,
    adapter,
    send,
    confirm,
    lookup,
    bind,
    deliver,
    refund,
    review,
    noteSendAnswer,
    forgetHealth,
    pause,
    notify,
    afterRefund,
    /** The run right after the SENDING commit. */
    fresh: () => runner.run(context, attempt(), adapter, prepared),
    /** Any later run: a retry, a delayed job, a restarted worker. */
    resume: (over: Partial<AttemptRow> = {}, orderId = ORDER) =>
      runner.run({ ...context, orderId }, attempt(over), adapter, null),
  };
}
