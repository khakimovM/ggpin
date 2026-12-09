import { BOUNCE_UNVERIFIED_ALERT_AFTER_MS, bounceUnverifiedAlertRef } from '@repo/shared';
import type { TonBounceWitness } from '../../../ton/ton-bounce-witness';
import type { TonLateService } from '../../../ton/ton-late.service';
import type { LateCheck } from '../../../ton/ton-late-writer';
import type { TonHotWalletAddress } from '../../../ton/ton-tokens';
import type { BounceItem } from '../late-bounce-page';
import type { LateFactsRepository } from '../late-facts.repository';
import { LateFactsStep, bounceStuck } from '../late-facts.step';
import type { ReconcileNotifier } from '../reconcile-notifier';
import type { ReconcileOrderLock } from '../reconcile-order-lock';

// K4 review finding 2: a recorded bounce that stays unverified longer than
// BOUNCE_UNVERIFIED_ALERT_AFTER_MS after its BOUNCED write is the owner's grouped
// `tonBounceUnverified` (one per hour of the look), never a silent stuck refund. A settled or a
// fresh bounce is not.

const WALLET = { network: 'testnet', rawAddress: '0:abc' } as unknown as TonHotWalletAddress;
const EMPTY = { items: [], next: null };
const NOW = Date.UTC(2030, 0, 1, 9, 30, 0);
const OLD = new Date(NOW - BOUNCE_UNVERIFIED_ALERT_AFTER_MS - 1);
const FRESH = new Date(NOW - BOUNCE_UNVERIFIED_ALERT_AFTER_MS);

const item = (since: Date, transferId = 't1'): BounceItem => ({ transferId, orderId: 'o1', since });
const wait = (why: string): LateCheck => ({ kind: 'WAIT', why });
const nothing = (why: string): LateCheck => ({ kind: 'NOTHING', why });

describe('bounceStuck', () => {
  it.each([
    ['WITNESS_NOT_FOUND', wait('WITNESS_NOT_FOUND')],
    ['NOT_FOUND', wait('NOT_FOUND')],
    ['NOT_A_RETURN', wait('NOT_A_RETURN')],
    ['WITNESS_DISAGREES', wait('WITNESS_DISAGREES')],
    ['a failed read', wait('GATEWAY')],
    ['an unreadable fact', nothing('NO_BOUNCE_FACT')],
    ['no witness configured', nothing('NO_WITNESS')],
    ['a fact of another payout', nothing('NOT_ITS_PAYOUT')],
    ['a busy or failed look', null],
  ])('%s, older than the threshold: stuck', (_name, check) => {
    expect(bounceStuck(item(OLD), check, NOW)).toBe(true);
    expect(bounceStuck(item(FRESH), check, NOW)).toBe(false);
  });

  it.each([
    ['verified now', { kind: 'WRITTEN', what: 'BOUNCE_WITNESSED' } as const],
    ['already verified', nothing('ALREADY')],
    ['not eligible any more', nothing('NOT_ELIGIBLE')],
  ])('%s: not stuck, however old', (_name, check) => {
    expect(bounceStuck(item(OLD), check, NOW)).toBe(false);
  });
});

function stepWith(items: readonly BounceItem[], checks: Record<string, LateCheck>) {
  const repository = {
    failedSuspectPage: () => Promise.resolve(EMPTY),
    hintPage: () => Promise.resolve({ ...EMPTY, foreign: [], otherLate: [] }),
    notSentPage: () => Promise.resolve(EMPTY),
    scanMarkPage: () => Promise.resolve(EMPTY),
    confirmedPage: () => Promise.resolve(EMPTY),
    unverifiedBouncePage: () => Promise.resolve({ items, next: null }),
  } as unknown as LateFactsRepository;
  const lock = {
    run: async (_orderId: string, fn: () => Promise<unknown>) => ({
      busy: false,
      value: await fn(),
    }),
  } as unknown as ReconcileOrderLock;
  const alerts: [string, string][] = [];
  const notifier = {
    alert: (kind: string, refId: string) => {
      alerts.push([kind, refId]);
      return Promise.resolve(true);
    },
  } as unknown as ReconcileNotifier;
  const bounces = {
    verify: (transferId: string) => Promise.resolve(checks[transferId] ?? nothing('ALREADY')),
  } as unknown as TonBounceWitness;
  const step = new LateFactsStep(
    repository,
    {} as unknown as TonLateService,
    bounces,
    notifier,
    lock,
    WALLET,
  );
  return { step, alerts };
}

describe('LateFactsStep: the grouped tonBounceUnverified alert', () => {
  it('several stuck bounces in one tick: ONE alert, refId = the hour of the look', async () => {
    const { step, alerts } = stepWith([item(OLD, 't1'), item(OLD, 't2')], {
      t1: wait('WITNESS_NOT_FOUND'),
      t2: wait('NOT_FOUND'),
    });
    await step.run({ nowMs: NOW });
    expect(alerts).toEqual([['tonBounceUnverified', bounceUnverifiedAlertRef(NOW)]]);
  });

  it('a fresh WAIT, or an old bounce verified now: no alert', async () => {
    const { step, alerts } = stepWith([item(FRESH, 't1'), item(OLD, 't2')], {
      t1: wait('WITNESS_NOT_FOUND'),
      t2: { kind: 'WRITTEN', what: 'BOUNCE_WITNESSED' },
    });
    await step.run({ nowMs: NOW });
    expect(alerts).toEqual([]);
  });
});
