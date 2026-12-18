import { describe, expect, it } from 'vitest';
import {
  fxAnchorRange,
  judgeLiveRate,
  liveFxAcceptRange,
  liveFxReferences,
  liveFxWindow,
  type LiveFxCandidate,
} from './live-fx-guard';
import { LIVE_FX_SOURCES } from './live-sources';

// The pure D-35 verdict (moved here from the worker): SA M1 (the owner's row stays an anchor) and
// SA M2 (a so'm rate may fall at most FX_DOWNSIDE_MAX_BPS below the window's high).
const at = new Date('2026-12-08T07:00:00.000Z');
const row = (rate: string) => ({ rate, createdAt: at });
type Row = ReturnType<typeof row>;

function judge(
  rate: string,
  extremes: readonly Row[],
  manual: Row | null,
  overrides: Partial<LiveFxCandidate> = {},
) {
  return judgeLiveRate({
    pair: 'USDT_UZS',
    rate,
    bounds: { min: '50', max: '20000' },
    references: { extremes, manual },
    firstAllowed: false,
    maxJumpBps: 1000,
    downsideBps: 300,
    ...overrides,
  });
}

describe('judgeLiveRate', () => {
  it('SA M1: the owner rate stays an anchor — M=100, L1=110 passes, L2=121 is refused', () => {
    const manual = row('100');
    expect(judge('110', [], manual)).toEqual({ ok: true });
    // L1 is now in the window; L2 is within 10% of L1 but 21% above the owner's rate.
    expect(judge('121', [row('110')], manual)).toEqual({ ok: false, cause: 'JUMP' });
  });

  it('SA M2: a fall of more than FX_DOWNSIDE_MAX_BPS below the high is DOWNSIDE', () => {
    const window = [row('12000'), row('12500')];
    expect(judge('12125', window, null)).toEqual({ ok: true }); // -3.0% of 12 500: allowed
    expect(judge('12124.99', window, null)).toEqual({ ok: false, cause: 'DOWNSIDE' });
    // The high may be the owner's row.
    expect(judge('12100', [row('12200')], row('12500'))).toEqual({ ok: false, cause: 'DOWNSIDE' });
  });

  it('SA M2: a rise keeps the 10% rule only; TON_USDT has no downside rule', () => {
    expect(judge('13700', [row('12500')], null)).toEqual({ ok: true }); // +9.6%
    expect(judge('13800', [row('12500')], null)).toEqual({ ok: false, cause: 'JUMP' });
    expect(judge('11400', [row('12500')], null, { downsideBps: null })).toEqual({ ok: true });
  });

  it.each(['TON_USDT', 'TON_UZS'] as const)(
    'D-116: %s may move by its limit from every anchor of the window, not more, both ways',
    (pair) => {
      const ton = { pair, downsideBps: null, bounds: null, maxJumpBps: 2000 };
      const window = [row('100'), row('110')];
      expect(judge('120', window, null, ton)).toEqual({ ok: true });
      expect(judge('120.01', window, null, ton)).toEqual({ ok: false, cause: 'JUMP' });
      expect(judge('88', window, null, ton)).toEqual({ ok: true }); // -20% of the high
      expect(judge('87.99', window, null, ton)).toEqual({ ok: false, cause: 'JUMP' });
      // The owner's row is an anchor too: 20% of it, whatever came after.
      expect(judge('125', [row('110')], row('100'), ton)).toEqual({ ok: false, cause: 'JUMP' });
      // The owner's setting moves the same rule: 30% takes it, 10% refuses even the 20% move.
      expect(judge('125', [row('110')], row('100'), { ...ton, maxJumpBps: 3000 })).toEqual({
        ok: true,
      });
      expect(judge('120', window, null, { ...ton, maxJumpBps: 1000 }).ok).toBe(false);
    },
  );

  it('D-116: the incident of 2026-12-17 (0.6916 -> 0.769 in a day) is a legal TON move', () => {
    const ton = {
      pair: 'TON_USDT' as const,
      downsideBps: null,
      bounds: { min: '0.5', max: '2' },
      maxJumpBps: 2000,
    };
    expect(judge('0.769', [row('0.6916360294117647'), row('0.759')], null, ton)).toEqual({
      ok: true,
    });
  });

  it('BOUNDS first, NOREF without anchors, the derived rate written without anchors', () => {
    expect(judge('30000', [row('12500')], null)).toEqual({ ok: false, cause: 'BOUNDS' });
    expect(judge('12500', [], null)).toEqual({ ok: false, cause: 'NOREF' });
    expect(judge('12500', [], null, { firstAllowed: true, bounds: null })).toEqual({ ok: true });
  });
});

describe('liveFxAcceptRange', () => {
  const ton = { pair: 'TON_USDT' as const, bounds: { min: '0.5', max: '50' }, downsideBps: null };
  const refs = (extremes: readonly Row[], manual: Row | null = null) => ({ extremes, manual });

  it('is what the limit leaves between the lowest and the highest anchor', () => {
    const references = refs([row('3.5'), row('3')]);
    expect(liveFxAcceptRange({ ...ton, references, maxJumpBps: 2000 })).toEqual({
      low: '2.8', // 3.5 − 20%
      high: '3.6', // 3 + 20%
    });
    expect(fxAnchorRange('TON_USDT', refs([row('3')], row('4')))).toEqual({ low: '3', high: '4' });
  });

  it('the absolute bounds and the so‘m DOWNSIDE rule cut it', () => {
    expect(
      liveFxAcceptRange({ ...ton, references: refs([row('0.55')]), maxJumpBps: 2000 }),
    ).toEqual({ low: '0.5', high: '0.66' });
    expect(
      liveFxAcceptRange({
        pair: 'USDT_UZS',
        bounds: { min: '9000', max: '13000' },
        references: refs([row('12500')]),
        maxJumpBps: 1000,
        downsideBps: 300,
      }),
    ).toEqual({ low: '12125', high: '13000' });
    const unbounded = { ...ton, bounds: null, references: refs([row('100')]), maxJumpBps: 500 };
    expect(liveFxAcceptRange(unbounded)).toEqual({ low: '95', high: '105' });
  });

  it('null: no anchor, or anchors further apart than a lowered limit allows', () => {
    expect(liveFxAcceptRange({ ...ton, references: refs([]), maxJumpBps: 2000 })).toBeNull();
    const apart = refs([row('3.5'), row('3')]);
    expect(liveFxAcceptRange({ ...ton, references: apart, maxJumpBps: 500 })).toBeNull();
  });

  it('agrees with the judge: both ends pass, a step outside is refused, for awkward rates', () => {
    const rates = ['0.6916360294117647', '1.37107', '5.0001', '3.333333333333333333', '0.75'];
    for (const a of rates) {
      for (const factor of ['1', '1.07', '0.96']) {
        for (const maxJumpBps of [500, 1234, 2000, 3000]) {
          const b = String(Number((Number(a) * Number(factor)).toFixed(9)));
          const references = refs([row(a), row(b)]);
          const rules = { ...ton, bounds: null, references, maxJumpBps };
          const range = liveFxAcceptRange(rules);
          if (range === null) continue;
          const ok = (rate: string) => judgeLiveRate({ ...rules, rate, firstAllowed: false }).ok;
          expect([ok(range.low), ok(range.high)]).toEqual([true, true]);
          const outside = (rate: string, step: number) => (Number(rate) + step).toFixed(6);
          expect(ok(outside(range.low, -0.000002))).toBe(false);
          expect(ok(outside(range.high, 0.000002))).toBe(false);
        }
      }
    }
  });
});

describe('liveFxReferences', () => {
  const now = new Date('2026-12-17T07:00:00.000Z');
  const { since, until } = liveFxWindow(now);

  function reads(manual: Row | null) {
    const asked: unknown[] = [];
    return {
      asked,
      latestManual: (...args: unknown[]) => {
        asked.push(['manual', ...args]);
        return Promise.resolve(manual);
      },
      extremes: (...args: unknown[]) => {
        asked.push(['extremes', ...args]);
        return Promise.resolve([row('3')]);
      },
    };
  }

  it('24 h back to the clock skew ahead, rows of the live label only', async () => {
    expect(since.toISOString()).toBe('2026-12-16T07:00:00.000Z');
    expect(until.toISOString()).toBe('2026-12-17T07:01:00.000Z');
    const fake = reads(null);
    expect(await liveFxReferences(fake, 'TON_USDT', now)).toEqual({
      extremes: [row('3')],
      manual: null,
    });
    expect(fake.asked).toEqual([
      ['manual', 'TON_USDT', since, until],
      ['extremes', 'TON_USDT', LIVE_FX_SOURCES.TON_USDT, since, until],
    ]);
  });

  it("starts at the owner's newer row (D-35 (e)), never before the window", async () => {
    const manual = { rate: '4', createdAt: new Date('2026-12-17T05:00:00.000Z') };
    const fake = reads(manual);
    expect((await liveFxReferences(fake, 'USDT_UZS', now)).manual).toBe(manual);
    expect(fake.asked[1]).toEqual([
      'extremes',
      'USDT_UZS',
      LIVE_FX_SOURCES.USDT_UZS,
      manual.createdAt,
      until,
    ]);
    const edge = reads({ rate: '4', createdAt: since });
    await liveFxReferences(edge, 'USDT_UZS', now);
    expect(edge.asked[1]).toEqual(['extremes', 'USDT_UZS', LIVE_FX_SOURCES.USDT_UZS, since, until]);
  });
});
