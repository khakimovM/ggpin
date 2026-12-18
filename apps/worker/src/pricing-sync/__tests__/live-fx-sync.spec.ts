import { Logger } from '@nestjs/common';
import {
  LIVE_FX_SOURCES,
  MANUAL_FX_SOURCE,
  derivedFxSource,
  type FxPair,
  type PriceAlertCause,
  type PriceAlertScope,
} from '@repo/shared';
import type { FxSource } from '../fx-sources/fx-source';
import { LiveFxSync } from '../live-fx-sync';
import type { LiveFxReads } from '../live-price.repository';
import type { StoredFxRate } from '../pricing-sync.repository';
import { FakeFxStore, dryRunConfig } from './pricing-fakes';

// K1 / D-35 (a)-(h) on fakes: the live sync's guards and what it writes. The repository's SQL is
// proven on Postgres in live-price-sync.e2e-spec.ts.
const NOW = new Date('2026-12-08T07:00:00.000Z');
const HOUR = 3_600_000;
const TON = LIVE_FX_SOURCES.TON_USDT;
const CBU = LIVE_FX_SOURCES.USDT_UZS;

interface Row extends StoredFxRate {
  readonly source: string;
}

class Reads implements LiveFxReads {
  rows: Row[] = [];
  clock = NOW;
  private next = 1;

  add(pair: FxPair, rate: string, source: string, agoMs: number): Row {
    const row = {
      id: `r${String(this.next++)}`,
      pair,
      rate,
      source,
      createdAt: new Date(NOW.getTime() - agoMs),
    };
    this.rows.push(row);
    return row;
  }

  dbNow(): Promise<Date> {
    return Promise.resolve(this.clock);
  }

  private inWindow(since: Date, until: Date) {
    return this.rows.filter((r) => r.createdAt >= since && r.createdAt <= until);
  }

  latestManual(pair: FxPair, since: Date, until: Date): Promise<StoredFxRate | null> {
    const rows = this.inWindow(since, until).filter(
      (r) => r.pair === pair && r.source === MANUAL_FX_SOURCE,
    );
    return Promise.resolve(rows.sort((a, b) => +a.createdAt - +b.createdAt).at(-1) ?? null);
  }

  extremes(pair: FxPair, source: string, since: Date, until: Date): Promise<StoredFxRate[]> {
    const rows = this.inWindow(since, until).filter((r) => r.pair === pair && r.source === source);
    const sorted = rows.sort((a, b) => Number(a.rate) - Number(b.rate));
    const ends = [sorted.at(-1), sorted[0]].filter((r): r is Row => r !== undefined);
    return Promise.resolve(ends.filter((r, i) => ends.indexOf(r) === i));
  }

  // Same classes as the repository: 'live' = both parents live; 'owner' = each parent live or
  // manual, at least one manual (what fx:set of one pair writes, decision 1c).
  derived(
    parents: 'live' | 'owner',
    since: Date,
    until: Date,
    newest = false,
  ): Promise<StoredFxRate[]> {
    const rows = this.inWindow(since, until).filter((r) => {
      const [a, b] = r.source.replace('derived:', '').split('*');
      const pa = this.rows.find((p) => p.id === a)?.source;
      const pb = this.rows.find((p) => p.id === b)?.source;
      const trusted =
        (pa === TON || pa === MANUAL_FX_SOURCE) && (pb === CBU || pb === MANUAL_FX_SOURCE);
      const owner = pa === MANUAL_FX_SOURCE || pb === MANUAL_FX_SOURCE;
      return r.pair === 'TON_UZS' && trusted && (parents === 'owner') === owner;
    });
    if (newest) return Promise.resolve(rows.slice(-1));
    const sorted = rows.sort((x, y) => Number(x.rate) - Number(y.rate));
    return Promise.resolve([sorted.at(-1), sorted[0]].filter((r): r is Row => r !== undefined));
  }
}

class Alerts {
  readonly raised: string[] = [];
  refused(scope: PriceAlertScope, cause: PriceAlertCause): Promise<void> {
    this.raised.push(`${scope}_${cause}`);
    return Promise.resolve();
  }
}

const liveSource = (
  ton: string,
  usdt: string,
  labels: { readonly ton: string; readonly usdt: string } = { ton: TON, usdt: CBU },
): FxSource => ({
  name: 'live',
  simulated: false,
  live: true,
  fetchRates: () =>
    Promise.resolve([
      { pair: 'TON_USDT', rate: ton, source: labels.ton },
      { pair: 'USDT_UZS', rate: usdt, source: labels.usdt },
    ]),
});

describe('live FX sync (K1, D-35)', () => {
  let reads: Reads;
  let store: FakeFxStore;
  let alerts: Alerts;
  let sync: LiveFxSync;
  let tonBps: number;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    reads = new Reads();
    store = new FakeFxStore();
    alerts = new Alerts();
    tonBps = 2000;
    const limit = { current: () => Promise.resolve(tonBps) };
    sync = new LiveFxSync(dryRunConfig(false), reads, store, alerts, limit);
  });
  afterEach(() => jest.restoreAllMocks());

  it('writes both live pairs and the derived TON_UZS when every guard passes', async () => {
    reads.add('TON_USDT', '3.2', TON, HOUR);
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    const result = await sync.run(liveSource('3.3', '12700'), NOW);
    expect(result).toEqual({ written: ['USDT_UZS', 'TON_USDT', 'TON_UZS'], skipped: [] });
    const [usdt, ton, derived] = store.written();
    expect(ton).toMatchObject({ pair: 'TON_USDT', rate: '3.3', source: TON });
    expect(usdt).toMatchObject({ pair: 'USDT_UZS', rate: '12700', source: CBU });
    expect(derived).toMatchObject({
      pair: 'TON_UZS',
      rate: '41910',
      source: derivedFxSource(ton?.id ?? '', usdt?.id ?? ''),
    });
    expect(alerts.raised).toEqual([]);
  });

  it('(g) a worker clock more than 30 s off the database clock writes nothing (SKEW)', async () => {
    reads.clock = new Date(NOW.getTime() + 30_001);
    expect((await sync.run(liveSource('3.3', '12700'), NOW)).written).toEqual([]);
    expect(store.written()).toEqual([]);
    expect(alerts.raised).toEqual(['CLOCK_SKEW']);
  });

  it('(a) a rate outside the configured bounds is refused (BOUNDS); the other pair is written', async () => {
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    const result = await sync.run(liveSource('25', '12700'), NOW);
    expect(result).toEqual({ written: ['USDT_UZS'], skipped: ['TON_USDT'] });
    expect(alerts.raised).toEqual(['TONUSDT_BOUNDS']);
  });

  it('(e) the first live rate with no reference and no owner rate is refused (NOREF)', async () => {
    expect((await sync.run(liveSource('3.3', '12700'), NOW)).written).toEqual([]);
    expect(alerts.raised).toEqual(['USDTUZS_NOREF', 'TONUSDT_NOREF']);
  });

  it("(e) the owner's fx:set anchors the first live rate, within 20% only", async () => {
    reads.add('TON_USDT', '3.2', MANUAL_FX_SOURCE, HOUR);
    reads.add('USDT_UZS', '12650', MANUAL_FX_SOURCE, HOUR);
    expect((await sync.run(liveSource('3.9', '12700'), NOW)).written).toEqual(['USDT_UZS']);
    expect(alerts.raised).toEqual(['TONUSDT_JUMP']);
  });

  it('the owner’s limit moves TON and the derived TON_UZS, never the dollar', async () => {
    const ton = reads.add('TON_USDT', '3.2', TON, HOUR);
    const usdt = reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_UZS', '40480', derivedFxSource(ton.id, usdt.id), HOUR);
    expect((await sync.run(liveSource('4', '12650'), NOW)).written).toEqual(['USDT_UZS']); // +25%
    tonBps = 3000;
    expect((await sync.run(liveSource('4', '12650'), NOW)).written).toEqual([
      'USDT_UZS',
      'TON_USDT',
      'TON_UZS',
    ]);
    expect((await sync.run(liveSource('4.2', '12650'), NOW)).skipped).toEqual(['TON_USDT']);
    expect((await sync.run(liveSource('3.2', '14000'), NOW)).skipped).toEqual(['USDT_UZS']); // +10.7%
    tonBps = 500;
    expect((await sync.run(liveSource('3.4', '12650'), NOW)).skipped).toEqual(['TON_USDT']); // +6.3%
    expect(alerts.raised).toEqual(['TONUSDT_JUMP', 'TONUSDT_JUMP', 'USDTUZS_JUMP', 'TONUSDT_JUMP']);
  });

  it('(b) ten small steps cannot walk the rate: every same-class row of 24 h is a reference', async () => {
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_USDT', '3.0', TON, 20 * HOUR);
    reads.add('TON_USDT', '3.25', TON, 10 * HOUR);
    reads.add('TON_USDT', '3.5', TON, HOUR); // 3.62 is within 20% of 3.5, not of 3.0
    expect((await sync.run(liveSource('3.62', '12700'), NOW)).skipped).toEqual(['TON_USDT']);
    expect(alerts.raised).toEqual(['TONUSDT_JUMP']);
  });

  it('(b) a reference older than 24 h does not count', async () => {
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_USDT', '3.0', TON, 24 * HOUR + 1);
    reads.add('TON_USDT', '3.25', TON, HOUR);
    expect((await sync.run(liveSource('3.62', '12700'), NOW)).written).toContain('TON_USDT');
  });

  it('(c) rows of another class are no reference: simulator, fixtures, the other live label', async () => {
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_USDT', '9', 'simulator', HOUR);
    reads.add('TON_USDT', '9', 'fixture', HOUR);
    reads.add('TON_USDT', '9', CBU, HOUR);
    reads.add('TON_USDT', '3.2', TON, 2 * HOUR);
    expect((await sync.run(liveSource('3.3', '12700'), NOW)).written).toContain('TON_USDT');
  });

  it('(e) a newer owner rate restarts the window: live rows before it no longer count', async () => {
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_USDT', '3.0', TON, 5 * HOUR);
    reads.add('TON_USDT', '4.0', MANUAL_FX_SOURCE, 2 * HOUR); // the owner confirmed a 33% move
    expect((await sync.run(liveSource('4.1', '12700'), NOW)).written).toContain('TON_USDT');
  });

  it('(h) a quote without its live label is not written (no alert: a code error)', async () => {
    reads.add('TON_USDT', '3.2', TON, HOUR);
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    const wrong = liveSource('3.3', '12700', { ton: 'live:other', usdt: CBU });
    expect(await sync.run(wrong, NOW)).toEqual({ written: ['USDT_UZS'], skipped: ['TON_USDT'] });
    expect(alerts.raised).toEqual([]);
  });

  it('(d) the derived TON_UZS is judged against the previous live-derived rows', async () => {
    const ton = reads.add('TON_USDT', '3.2', TON, HOUR);
    const usdt = reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_UZS', '40480', derivedFxSource(ton.id, usdt.id), HOUR);
    // +18.75% and +5.3%: each parent passes, the product moves 25% and is refused.
    const result = await sync.run(liveSource('3.8', '13320'), NOW);
    expect(result.written).toEqual(['USDT_UZS', 'TON_USDT']);
    expect(alerts.raised).toEqual(['TONUZS_JUMP']);
  });

  it('decision 1a/1d: TON falling 5% writes TON_USDT and the derived TON_UZS (no DOWNSIDE)', async () => {
    const ton = reads.add('TON_USDT', '3.2', TON, HOUR);
    const usdt = reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_UZS', '40480', derivedFxSource(ton.id, usdt.id), HOUR);
    const result = await sync.run(liveSource('3.04', '12650'), NOW);
    expect(result.written).toEqual(['USDT_UZS', 'TON_USDT', 'TON_UZS']);
    expect(alerts.raised).toEqual([]);
  });

  it('decision 1a: the derived TON_UZS keeps its own JUMP rule', async () => {
    const ton = reads.add('TON_USDT', '3.2', TON, HOUR);
    const usdt = reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_UZS', '40480', derivedFxSource(ton.id, usdt.id), HOUR);
    // TON -19% and USDT_UZS -2.5%: each passes, the product falls 21%.
    const result = await sync.run(liveSource('2.592', '12333.75'), NOW);
    expect(result.written).toEqual(['USDT_UZS', 'TON_USDT']);
    expect(alerts.raised).toEqual(['TONUZS_JUMP']);
  });

  it('D-116: TON 15% up in a day is written with its derived TON_UZS, nothing is alerted', async () => {
    const ton = reads.add('TON_USDT', '3.2', TON, HOUR);
    const usdt = reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_UZS', '40480', derivedFxSource(ton.id, usdt.id), HOUR);
    const result = await sync.run(liveSource('3.68', '12650'), NOW);
    expect(result.written).toEqual(['USDT_UZS', 'TON_USDT', 'TON_UZS']);
    expect(alerts.raised).toEqual([]);
  });

  it('decision 1d: USDT_UZS 4% down is DOWNSIDE until the owner confirms it with fx:set', async () => {
    const ton = reads.add('TON_USDT', '3.2', TON, HOUR);
    const usdt = reads.add('USDT_UZS', '12650', CBU, HOUR);
    reads.add('TON_UZS', '40480', derivedFxSource(ton.id, usdt.id), HOUR);
    expect((await sync.run(liveSource('3.2', '12144'), NOW)).skipped).toEqual(['USDT_UZS']);
    expect(alerts.raised).toEqual(['USDTUZS_DOWNSIDE']);
    // fx:set USDT_UZS 12150 (and, decision 1c, the derived rate from it and the live TON row).
    const owner = reads.add('USDT_UZS', '12150', MANUAL_FX_SOURCE, 60_000);
    reads.add('TON_UZS', '38880', derivedFxSource(ton.id, owner.id), 60_000);
    const opened = await sync.run(liveSource('3.2', '12144'), NOW);
    expect(opened).toEqual({ written: ['USDT_UZS', 'TON_USDT', 'TON_UZS'], skipped: [] });
    expect(alerts.raised).toEqual(['USDTUZS_DOWNSIDE']);
  });

  it('SA M2: USDT_UZS more than 3% below the 24 h high is DOWNSIDE', async () => {
    reads.add('TON_USDT', '3.2', TON, HOUR);
    reads.add('USDT_UZS', '12650', CBU, HOUR);
    expect((await sync.run(liveSource('3.2', '12200'), NOW)).skipped).toEqual(['USDT_UZS']);
    expect(alerts.raised).toEqual(['USDTUZS_DOWNSIDE']);
  });
});
