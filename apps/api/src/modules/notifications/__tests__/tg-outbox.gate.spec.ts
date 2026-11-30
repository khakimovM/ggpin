import { gateDelayMs } from '../tg-outbox.consumer';
import { CHAT_LANES, laneOf } from '../tg-outbox.slots';

// The per-chat gate keeps 1 msg/s. Only an api critical job (and the owner's code) waits on the
// gate's PTTL; every other one holds a slot of its chat's grid (tg-outbox.slots.ts, P11-S6 round 4).
describe('chat gate delay of an api critical job', () => {
  it('comes back exactly when the gate opens', () => {
    expect(gateDelayMs(640)).toBe(640);
    expect(gateDelayMs(0)).toBe(1);
  });

  it('a gate that just expired (-2): retry at once; no expiry (-1): a full second', () => {
    expect(gateDelayMs(-2)).toBe(5);
    expect(gateDelayMs(-1)).toBe(1000);
  });
});

// SA L-5: one lane per source and tier, so a flood of one source never queues another's alert.
describe('the lane of a job', () => {
  it('an api critical job reserves nothing, whoever produced it', () => {
    for (const source of ['api', 'fulfillment', 'bankfeed'] as const) {
      expect(laneOf('critical', source)).toBeNull();
    }
  });

  it('worker critical alerts get a lane per worker source', () => {
    expect(laneOf('workerCritical', 'fulfillment')).toBe('wc:fulfillment');
    expect(laneOf('workerCritical', 'bankfeed')).toBe('wc:bankfeed');
  });

  // SA M-2 (round 5): one ordinary lane per worker role, so a bankfeed flood never holds back
  // fulfillment's ordinary alerts (tonLowBalance, fragmentSessionDead, held).
  it('ordinary messages: one lane per source', () => {
    expect(laneOf('normal', 'api')).toBe('n:api');
    expect(laneOf('normal', 'fulfillment')).toBe('n:fulfillment');
    expect(laneOf('normal', 'bankfeed')).toBe('n:bankfeed');
  });

  it('five distinct lanes, so slot i mod 5 names exactly one', () => {
    expect(new Set(CHAT_LANES).size).toBe(5);
    expect(CHAT_LANES).toHaveLength(5);
  });
});
