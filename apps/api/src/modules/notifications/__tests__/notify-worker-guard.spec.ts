import {
  ORDER_EFFECTS_ACTIONS,
  alertRef,
  fixedPriceAlertRef,
  WORKER_AUDIT_MAX_AGE_MS,
  WORKER_NOTICE_MAX_AGE_MS,
  type NotifyJob,
  type OrderStatus,
  type WorkerAlertAudit,
  type WorkerRefTable,
} from '@repo/shared';
import type { NotifyWorkerFactsRepository } from '../notify-worker-facts.repository';
import { WorkerNotifyGuard } from '../notify-worker-guard';

// P11-S6 round 3: the row checks of an admitted job from a worker queue. The shared rules are
// unit-tested in packages/shared (notify-worker-refs / -audit / -notices); this proves the guard
// reads the rows the refId names and acts on the answer. Synthetic cuid2-shaped ids.
const NOW = new Date('2030-01-01T09:00:00.000Z');
const ORDER = 'ordera1b2c3d4e5f6g7h8i9';
const AUDIT = 'audita1b2c3d4e5f6g7h8i9';
const PAYMENT = 'paymenta1b2c3d4e5f6g7h8i9';
const TRANSFER = 'transfera1b2c3d4e5f6g7h8';
const ago = (ms: number) => new Date(NOW.getTime() - ms);

const auditRow = (over: Partial<WorkerAlertAudit> = {}): WorkerAlertAudit => ({
  id: AUDIT,
  action: ORDER_EFFECTS_ACTIONS.reviewResolve,
  targetType: 'Order',
  targetId: ORDER,
  actorType: 'CLI',
  createdAt: ago(60_000),
  ...over,
});

interface Rows {
  readonly existing?: readonly string[];
  readonly audit?: WorkerAlertAudit | null;
  readonly payment?: { provider: string; confirmedAt: Date | null } | null;
  readonly order?: {
    status: OrderStatus;
    deliveredAt: Date | null;
    updatedAt: Date;
    refundedAt: Date | null;
  } | null;
}

function guardWith(rows: Rows = {}) {
  const reads: string[] = [];
  const existing = rows.existing ?? [ORDER, AUDIT, TRANSFER];
  const facts = {
    exists: (table: WorkerRefTable, id: string) => {
      reads.push(`${table}:${id}`);
      return Promise.resolve(existing.includes(id));
    },
    audit: (id: string) => {
      reads.push(`audit:${id}`);
      return Promise.resolve(rows.audit === undefined ? auditRow() : rows.audit);
    },
    payment: (id: string) => {
      reads.push(`payment:${id}`);
      const fallback = { provider: 'P2P_CARD', confirmedAt: ago(60_000) };
      return Promise.resolve(rows.payment === undefined ? fallback : rows.payment);
    },
    order: (id: string) => {
      reads.push(`order:${id}`);
      const fallback = {
        status: 'DELIVERED' as const,
        deliveredAt: ago(60_000),
        updatedAt: ago(60_000),
        refundedAt: null,
      };
      return Promise.resolve(rows.order === undefined ? fallback : rows.order);
    },
  };
  const guard = new WorkerNotifyGuard(facts as unknown as NotifyWorkerFactsRepository, {
    now: () => NOW,
  });
  return { check: (job: NotifyJob) => guard.check(job), reads };
}

const alert = (
  name:
    | 'adminAction'
    | 'reviewResolved'
    | 'tonBounced'
    | 'foreignChat'
    | 'cardLimit'
    | 'fragmentAdapterDown'
    | 'fragmentConfirmFailed'
    | 'fixedPriceBelowFloor'
    | 'fixedPriceRestored',
  refId: string,
) => ({ kind: 'OWNER_ALERT', alert: name, refId }) as const;

describe('WorkerNotifyGuard: refId shape and subject row (audit L-1)', () => {
  it('refuses a malformed refId without reading anything', async () => {
    const g = guardWith();
    expect(await g.check(alert('tonBounced', 'not-a-row'))).toBe('bad-ref');
    expect(await g.check(alert('tonBounced', `${TRANSFER}_extra`))).toBe('bad-ref');
    expect(g.reads).toEqual([]);
  });

  it('renders when the subject row exists, refuses when it does not', async () => {
    expect(await guardWith().check(alert('tonBounced', TRANSFER))).toBe('ok');
    const g = guardWith({ existing: [] });
    expect(await g.check(alert('tonBounced', TRANSFER))).toBe('no-subject');
    expect(g.reads).toEqual([`tonTransfer:${TRANSFER}`]);
  });

  it('cardLimit (owner 2026-11-29): the CARD_LIMIT review row; a malformed or missing one is refused', async () => {
    const REVIEW = 'reviewa1b2c3d4e5f6g7h8i9';
    const g = guardWith({ existing: [REVIEW] });
    expect(await g.check(alert('cardLimit', REVIEW))).toBe('ok');
    expect(g.reads).toEqual([`paymentReview:${REVIEW}`]);
    expect(await guardWith().check(alert('cardLimit', REVIEW))).toBe('no-subject');
    const bad = guardWith({ existing: [REVIEW] });
    expect(await bad.check(alert('cardLimit', `${REVIEW}_493000`))).toBe('bad-ref');
    expect(bad.reads).toEqual([]);
  });

  it('a row-less alert is checked by its shape only', async () => {
    const g = guardWith({ existing: [] });
    expect(await g.check(alert('foreignChat', alertRef.foreignChat('HUMO_BOT', NOW)))).toBe('ok');
    expect(g.reads).toEqual([]);
  });

  // SA M-1r (b), round 4: a row-less ref is current only in its own hour, the one before or after
  // (measured on the api clock), so an old ref can no longer be replayed as fuel.
  // SA L-3 (round 5): only the past is stale; a period two or more ahead is a malformed ref (refused).
  it('a row-less ref of a past hour is stale, of a future one refused, before any read', async () => {
    const HOUR = 3_600_000;
    const at = (ms: number) => alert('foreignChat', alertRef.foreignChat('HUMO_BOT', ago(ms)));
    expect(await guardWith().check(at(HOUR))).toBe('ok');
    expect(await guardWith().check(at(-HOUR))).toBe('ok');
    const g = guardWith();
    expect(await g.check(at(2 * HOUR))).toBe('stale-ref');
    expect(await g.check(at(-2 * HOUR))).toBe('bad-ref');
    expect(await g.check(at(-400 * 24 * HOUR))).toBe('bad-ref');
    // NOW is api hour 525960: 520000 is long past, 527000 some 43 days ahead.
    expect(await g.check(alert('foreignChat', 'HUMO_BOT_520000'))).toBe('stale-ref');
    expect(await g.check(alert('foreignChat', 'HUMO_BOT_527000'))).toBe('bad-ref');
    expect(g.reads).toEqual([]);
  });
});

// Phase 5 S8 round 2: the real Fragment adapter's latch, `<SHAPE|PAYEE>_<UTC day>`, no row.
describe('WorkerNotifyGuard: fragmentAdapterDown (fulfillment role)', () => {
  // NOW (2030-01-01) is UTC day 21915.
  it('today, yesterday or tomorrow renders without a read; older is stale, later refused', async () => {
    const g = guardWith({ existing: [] });
    for (const ref of ['SHAPE_21915', 'PAYEE_21914', 'SHAPE_21916', 'CONFIG_21915']) {
      expect(await g.check(alert('fragmentAdapterDown', ref))).toBe('ok');
    }
    expect(await g.check(alert('fragmentAdapterDown', 'SHAPE_21913'))).toBe('stale-ref');
    expect(await g.check(alert('fragmentAdapterDown', 'PAYEE_21917'))).toBe('bad-ref');
    expect(await g.check(alert('fragmentAdapterDown', 'LOOKUP_21915'))).toBe('bad-ref');
    expect(await g.check(alert('fragmentAdapterDown', `${ORDER}_21915`))).toBe('bad-ref');
    expect(g.reads).toEqual([]);
  });
});

describe('WorkerNotifyGuard: audit rows (audit L-2, round 2)', () => {
  it('adminAction: an operator row of a replayed action', async () => {
    expect(await guardWith().check(alert('adminAction', AUDIT))).toBe('ok');
    const system = guardWith({ audit: auditRow({ actorType: 'SYSTEM' }) });
    expect(await system.check(alert('adminAction', AUDIT))).toBe('no-audit');
    const old = guardWith({ audit: auditRow({ createdAt: ago(WORKER_AUDIT_MAX_AGE_MS + 1) }) });
    expect(await old.check(alert('adminAction', AUDIT))).toBe('no-audit');
    const other = guardWith({ audit: auditRow({ action: 'CARD_PAUSE' }) });
    expect(await other.check(alert('adminAction', AUDIT))).toBe('no-audit');
  });

  it("reviewResolved: the order's own review row; another order's is refused", async () => {
    const ref = `${ORDER}_${AUDIT}`;
    const g = guardWith();
    expect(await g.check(alert('reviewResolved', ref))).toBe('ok');
    expect(g.reads).toEqual([`order:${ORDER}`, `audit:${AUDIT}`]);
    const foreign = guardWith({ audit: auditRow({ targetId: 'otherorder1b2c3d4e5f6g7h8' }) });
    expect(await foreign.check(alert('reviewResolved', ref))).toBe('no-audit');
    expect(await guardWith({ audit: null }).check(alert('reviewResolved', ref))).toBe('no-audit');
  });
});

describe('WorkerNotifyGuard: customer notices (audit L-2, round 3)', () => {
  const topup: NotifyJob = { kind: 'TOPUP_CREDITED', refId: PAYMENT };
  const delivered: NotifyJob = { kind: 'ORDER_DELIVERED', refId: ORDER };
  const review: NotifyJob = { kind: 'ORDER_REVIEW', refId: ORDER };

  it('a fresh P2P_CARD top-up renders; another provider is refused, an old one is stale', async () => {
    expect(await guardWith().check(topup)).toBe('ok');
    const click = guardWith({ payment: { provider: 'CLICK', confirmedAt: ago(1) } });
    expect(await click.check(topup)).toBe('bad-notice');
    const old = { provider: 'P2P_CARD', confirmedAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1) };
    expect(await guardWith({ payment: old }).check(topup)).toBe('stale-notice');
    expect(await guardWith({ payment: null }).check(topup)).toBe('no-subject');
  });

  // SA L-3 (round 5): a row dated beyond the clock skew (5 min) ahead is refused, not stale or ok.
  it('a top-up confirmed in the future beyond the skew is refused; within it, fine', async () => {
    const ahead = (ms: number) => ({ provider: 'P2P_CARD', confirmedAt: ago(-ms) });
    expect(await guardWith({ payment: ahead(60_000) }).check(topup)).toBe('ok');
    expect(await guardWith({ payment: ahead(6 * 60_000) }).check(topup)).toBe('bad-notice');
  });

  it('a delivered notice needs a recent delivery', async () => {
    expect(await guardWith().check(delivered)).toBe('ok');
    const old = {
      status: 'DELIVERED' as const,
      deliveredAt: ago(WORKER_NOTICE_MAX_AGE_MS + 1),
      updatedAt: ago(1),
      refundedAt: null,
    };
    expect(await guardWith({ order: old }).check(delivered)).toBe('stale-notice');
  });

  // SA L-6 (round 4): a refund notice is as old as its REFUND ledger entry; a later write to the order
  // (updatedAt) does not make an old refund fresh again.
  it('a refunded notice needs a recent REFUND entry, whatever updatedAt says', async () => {
    const refunded: NotifyJob = { kind: 'ORDER_REFUNDED', refId: ORDER };
    const order = (refundedAt: Date | null) => ({
      status: 'REFUNDED' as const,
      deliveredAt: null,
      updatedAt: ago(1),
      refundedAt,
    });
    expect(await guardWith({ order: order(ago(60_000)) }).check(refunded)).toBe('ok');
    const old = order(ago(WORKER_NOTICE_MAX_AGE_MS + 1));
    expect(await guardWith({ order: old }).check(refunded)).toBe('stale-notice');
    expect(await guardWith({ order: order(null) }).check(refunded)).toBe('bad-notice');
  });

  it('a review notice only while the order is in review or held', async () => {
    const held = {
      status: 'HELD' as const,
      deliveredAt: null,
      updatedAt: ago(1),
      refundedAt: null,
    };
    expect(await guardWith({ order: held }).check(review)).toBe('ok');
    expect(await guardWith().check(review)).toBe('stale-notice');
  });

  it('a malformed customer refId is refused before any read', async () => {
    const g = guardWith();
    expect(await g.check({ kind: 'ORDER_DELIVERED', refId: 'o1' })).toBe('bad-ref');
    expect(g.reads).toEqual([]);
  });
});

// Phase 5 S8 stage 2 (owner 2026-12-02): confirmReq failed after DELIVERED; refId = the order.
describe('WorkerNotifyGuard: fragmentConfirmFailed (fulfillment role)', () => {
  it('renders for an existing order, refuses a missing one or a composite ref', async () => {
    const g = guardWith();
    expect(await g.check(alert('fragmentConfirmFailed', ORDER))).toBe('ok');
    expect(g.reads).toEqual([`order:${ORDER}`]);
    expect(await guardWith({ existing: [] }).check(alert('fragmentConfirmFailed', ORDER))).toBe(
      'no-subject',
    );
    const bad = guardWith();
    expect(await bad.check(alert('fragmentConfirmFailed', `${ORDER}_x`))).toBe('bad-ref');
    expect(bad.reads).toEqual([]);
  });
});

// D-87 (5): the fixed-price watch names the pack and the UTC day (`<skuId>_<day>`).
describe('WorkerNotifyGuard: fixed-price alerts (fulfillment role)', () => {
  const SKU = 'skua1b2c3d4e5f6g7h8i9j0k';
  const ref = (at: Date) => fixedPriceAlertRef(SKU, at.getTime());

  it.each(['fixedPriceBelowFloor', 'fixedPriceRestored'] as const)(
    '%s: renders for an existing pack of today, refuses a missing one, an old day or a bare id',
    async (name) => {
      const g = guardWith({ existing: [SKU] });
      expect(await g.check(alert(name, ref(NOW)))).toBe('ok');
      expect(g.reads).toEqual([`sku:${SKU}`]);
      expect(await guardWith({ existing: [] }).check(alert(name, ref(NOW)))).toBe('no-subject');
      expect(await g.check(alert(name, ref(ago(3 * 24 * 3_600_000))))).toBe('stale-ref');
      const bad = guardWith({ existing: [SKU] });
      expect(await bad.check(alert(name, SKU))).toBe('bad-ref');
      expect(bad.reads).toEqual([]);
    },
  );
});
