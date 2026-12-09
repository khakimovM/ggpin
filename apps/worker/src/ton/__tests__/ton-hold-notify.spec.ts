import { heldAlertRef } from '@repo/shared';
import {
  compromisedNoticesOf,
  heldNoticesOf,
  stopNotices,
  type HoldNoticeSource,
} from '../ton-hold-notify';
import { earlierPayoutNotice, heldNotices } from '../ton-notices';
import { compromisedNotices } from '../ton-wallet-compromise';

// The notices of a payout that signed nothing (moved out of TonSenderService at the K6 + K8
// merge): the hold's notices carry the HELD event's hour (K6), a failed read of it falls back to
// now, the K8 incident adds its critical alert, and a stop says only what its reason calls for.

const HELD_AT = Date.UTC(2030, 0, 1, 9, 30);
const request = { orderId: 'order1', attemptId: 'attempt1' };
const WALLET = `0:${'c'.repeat(64)}`;

function source(over: Partial<HoldNoticeSource> = {}): HoldNoticeSource {
  return {
    heldAtMs: () => Promise.resolve(HELD_AT),
    tonHoldOf: () => Promise.resolve(null),
    earlierLivePayout: () => Promise.resolve(null),
    openCompromise: () => Promise.resolve(null),
    ...over,
  };
}

const logger = () => ({ error: jest.fn() });

describe('ton-hold-notify', () => {
  it('heldNoticesOf: the grouped ids of the hold time', async () => {
    const notices = await heldNoticesOf(source(), 'order1', 'LIMIT_DAILY');
    expect(notices).toEqual(heldNotices('order1', 'LIMIT_DAILY', HELD_AT));
    expect(notices).toContainEqual({
      kind: 'ALERT',
      alert: 'held',
      refId: heldAlertRef('LIMIT_DAILY', HELD_AT),
    });
  });

  it('a failed read of the hold time still sends the notices (this clock)', async () => {
    const before = Date.now();
    const failing = source({ heldAtMs: () => Promise.reject(new Error('db down')) });
    const notices = await heldNoticesOf(failing, 'order1', 'LOW_BALANCE');
    const after = Date.now();
    const refs = notices.flatMap((n) => (n.kind === 'ALERT' ? [n.refId] : []));
    expect([heldAlertRef('LOW_BALANCE', before), heldAlertRef('LOW_BALANCE', after)]).toContain(
      refs[0],
    );
  });

  it('compromisedNoticesOf (K8): the hold notices of its hour plus tonWalletCompromised', async () => {
    expect(await compromisedNoticesOf(source(), 'order1', 'attempt1', 'transfer1')).toEqual(
      compromisedNotices('order1', 'attempt1', 'transfer1', HELD_AT),
    );
  });

  it('EARLIER_PAYOUT_LIVE: the earlier transfer alert, or nothing when none is found', async () => {
    const log = logger();
    const found = source({ earlierLivePayout: () => Promise.resolve('transfer0') });
    expect(await stopNotices(found, log, request, 'EARLIER_PAYOUT_LIVE', WALLET)).toEqual([
      earlierPayoutNotice('transfer0', 'attempt1'),
    ]);
    expect(await stopNotices(source(), log, request, 'EARLIER_PAYOUT_LIVE', WALLET)).toEqual([]);
    expect(log.error).toHaveBeenCalledTimes(2);
  });

  it('ORDER_NOT_PROCESSING: the TON hold is told again; no TON hold: nothing', async () => {
    const held = source({
      tonHoldOf: () =>
        Promise.resolve({
          reason: 'ADAPTER_ERROR',
          attemptId: 'attempt1',
          error: 'PAY_ADDRESS_NOT_ALLOWED',
        }),
    });
    expect(await stopNotices(held, logger(), request, 'ORDER_NOT_PROCESSING', WALLET)).toEqual(
      heldNotices('order1', 'ADAPTER_ERROR', HELD_AT),
    );
    expect(await stopNotices(source(), logger(), request, 'ORDER_NOT_PROCESSING', WALLET)).toEqual(
      [],
    );
  });

  it('CR m2: a replayed WALLET_COMPROMISED hold re-sends the critical alert of the open incident', async () => {
    const asked: string[] = [];
    const held = source({
      tonHoldOf: () =>
        Promise.resolve({
          reason: 'ADAPTER_ERROR',
          attemptId: 'attempt0',
          error: 'WALLET_COMPROMISED',
        }),
      openCompromise: (wallet) => {
        asked.push(wallet);
        return Promise.resolve({ auditId: 'audit1', transferId: 'transfer1' });
      },
    });
    // The held attempt (attempt0), not this job's: the ids of the original hold, so a dedupe.
    expect(await stopNotices(held, logger(), request, 'ORDER_NOT_PROCESSING', WALLET)).toEqual(
      compromisedNotices('order1', 'attempt0', 'transfer1', HELD_AT),
    );
    expect(asked).toEqual([WALLET]);
    expect(compromisedNotices('order1', 'attempt0', 'transfer1', HELD_AT)).toContainEqual({
      kind: 'ALERT',
      alert: 'tonWalletCompromised',
      refId: 'transfer1_attempt0',
    });
  });

  it('CR m2: no incident open any more (the owner rotated): the hold notices only', async () => {
    const held = source({
      tonHoldOf: () =>
        Promise.resolve({
          reason: 'ADAPTER_ERROR',
          attemptId: 'attempt0',
          error: 'WALLET_COMPROMISED',
        }),
    });
    expect(await stopNotices(held, logger(), request, 'ORDER_NOT_PROCESSING', WALLET)).toEqual(
      heldNotices('order1', 'ADAPTER_ERROR', HELD_AT),
    );
  });

  it('any other stop says nothing', async () => {
    expect(await stopNotices(source(), logger(), request, 'REF_TAKEN', WALLET)).toEqual([]);
  });
});
