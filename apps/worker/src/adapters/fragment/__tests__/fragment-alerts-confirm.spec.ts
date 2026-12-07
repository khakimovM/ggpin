import { Logger } from '@nestjs/common';
import { notifyJobId, notifyJobSchema } from '@repo/shared';
import { CONFIRM_FAILED_ALERTS_PER_DAY, FragmentAlerts, adapterDownRef } from '../fragment-alerts';

// Stage 2 (owner 2026-12-02): `fragmentConfirmFailed` (refId = the order, one per order) and the
// CONFIG cause of `fragmentAdapterDown`. Valid notify jobs, failures logged and never thrown.

const ORDER = 'cmorder0000000000000000001';
const DAY_MS = 86_400_000;

afterEach(() => jest.restoreAllMocks());

describe('FragmentAlerts.confirmFailed', () => {
  it('queues one OWNER_ALERT per order under its stable job id', async () => {
    const add = jest.fn(() => Promise.resolve({}));
    const alerts = new FragmentAlerts({ add });
    await alerts.confirmFailed(ORDER);
    await alerts.confirmFailed(ORDER);
    const calls = add.mock.calls as unknown as [string, unknown, { jobId: string }][];
    const job = { kind: 'OWNER_ALERT', alert: 'fragmentConfirmFailed', refId: ORDER } as const;
    expect(calls[0]?.[1]).toEqual(job);
    expect(notifyJobSchema.safeParse(job).success).toBe(true);
    expect(calls[0]?.[2].jobId).toBe(notifyJobId(job));
    // A second failure of the same order is the same job: BullMQ drops it.
    expect(calls[1]?.[2].jobId).toBe(calls[0]?.[2].jobId);
  });

  it('an invalid order id or a queue failure is logged, never thrown', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const add = jest.fn(() => Promise.reject(new Error('redis down')));
    const alerts = new FragmentAlerts({ add });
    await expect(alerts.confirmFailed(ORDER)).resolves.toBeUndefined();
    await expect(alerts.confirmFailed('not an id!')).resolves.toBeUndefined();
    expect(add).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalledTimes(2);
  });
});

describe('FragmentAlerts.adapterDown: CONFIG', () => {
  it('CONFIG_<UTC day> is a valid notify job', async () => {
    const add = jest.fn(() => Promise.resolve({}));
    await new FragmentAlerts({ add }).adapterDown('CONFIG', 21_915 * DAY_MS);
    const calls = add.mock.calls as unknown as [string, unknown][];
    expect(calls[0]?.[1]).toEqual({
      kind: 'OWNER_ALERT',
      alert: 'fragmentAdapterDown',
      refId: adapterDownRef('CONFIG', 21_915 * DAY_MS),
    });
    expect(notifyJobSchema.safeParse(calls[0]?.[1]).success).toBe(true);
  });
});

describe('FragmentAlerts.confirmFailed: the daily cap (CR #6)', () => {
  it('at most CONFIRM_FAILED_ALERTS_PER_DAY a day, the rest only logged; a new day starts again', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const add = jest.fn(() => Promise.resolve({}));
    const alerts = new FragmentAlerts({ add });
    const day = 21_915 * DAY_MS;
    const order = (n: number) => `cmorder${String(n).padStart(19, '0')}`;
    for (let n = 0; n < CONFIRM_FAILED_ALERTS_PER_DAY + 3; n += 1) {
      await alerts.confirmFailed(order(n), day + n);
    }
    expect(add).toHaveBeenCalledTimes(CONFIRM_FAILED_ALERTS_PER_DAY);
    expect(error).toHaveBeenCalledTimes(3);
    await alerts.confirmFailed(order(99), day + DAY_MS);
    expect(add).toHaveBeenCalledTimes(CONFIRM_FAILED_ALERTS_PER_DAY + 1);
  });
});
