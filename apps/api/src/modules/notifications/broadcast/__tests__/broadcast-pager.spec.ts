import type { BroadcastAudience, TgBroadcastJob } from '@repo/shared';
import type { TgOutboxEnqueuer } from '../../tg-outbox.enqueuer';
import { BroadcastPager, broadcastMessageId, broadcastPageJobId } from '../broadcast-pager';
import type { BroadcastRepository, PagerRow, Recipient } from '../broadcast.repository';
import { CONFIG, Delayed, NIGHT, NOON, control, jobOf } from './broadcast-fakes';

const USERS: Recipient[] = Array.from({ length: 230 }, (_, i) => ({
  id: `u${String(i).padStart(4, '0')}`,
  telegramId: BigInt(700_000 + i),
  locale: i % 2 === 0 ? 'uz' : 'ru',
}));

/** The send-side repository + the outbox, in memory: job ids dedupe like BullMQ's. */
function setup(now = NOON) {
  const state: { row: PagerRow; finished: boolean; staleRead: PagerRow | null } = {
    row: { status: 'SENDING', audience: { kind: 'all' }, cursorUserId: null },
    finished: false,
    staleRead: null,
  };
  const repo = {
    pagerRow: () => Promise.resolve({ ...(state.staleRead ?? state.row) }),
    page: (_a: BroadcastAudience, cursor: string | null, take: number) =>
      Promise.resolve(USERS.filter((u) => cursor === null || u.id > cursor).slice(0, take)),
    advance: (_id: string, from: string | null, to: string) => {
      if (state.row.status !== 'SENDING' || state.row.cursorUserId !== from) {
        return Promise.resolve(false);
      }
      state.row = { ...state.row, cursorUserId: to };
      return Promise.resolve(true);
    },
    finish: () => {
      if (state.row.status !== 'SENDING') return Promise.resolve(false);
      state.row = { ...state.row, status: 'DONE' };
      state.finished = true;
      return Promise.resolve(true);
    },
  };
  const queued = new Map<string, TgBroadcastJob>();
  const pages: { id: string; delay: number }[] = [];
  const outbox = {
    enqueueBroadcast: (id: string, job: TgBroadcastJob) => {
      if (!queued.has(id)) queued.set(id, job);
      return Promise.resolve();
    },
    addBroadcastPage: (id: string, _b: string, delay: number) => {
      pages.push({ id, delay });
      return Promise.resolve();
    },
  };
  const pager = new BroadcastPager(
    repo as unknown as BroadcastRepository,
    outbox as unknown as TgOutboxEnqueuer,
    { now: () => now },
    CONFIG,
  );
  const run = () => pager.run(jobOf({ broadcastId: 'b1' }), control().ctl);
  return { state, queued, pages, run };
}

describe('BroadcastPager (broadcast-send, docs/07 «Rassilka»)', () => {
  it('pages users by id (100 = 25/s x 4 s), moves the cursor and schedules the next page', async () => {
    const t = setup();
    await t.run();
    expect(t.queued.size).toBe(100);
    expect(t.state.row.cursorUserId).toBe('u0099');
    expect(t.pages).toEqual([{ id: broadcastPageJobId('b1', 'u0099'), delay: 4_000 }]);
    expect(t.queued.get(broadcastMessageId('b1', 'u0001'))).toEqual({
      broadcastId: 'b1',
      chatId: '700001',
      userId: 'u0001',
      locale: 'ru',
    });
  });

  it('runs to the end and finishes SENDING -> DONE; everybody exactly once', async () => {
    const t = setup();
    for (let i = 0; i < 4; i += 1) await t.run();
    expect(t.queued.size).toBe(230);
    expect(t.state.finished).toBe(true);
    expect(t.pages).toHaveLength(3);
  });

  it('a restart that re-runs a page queued but not recorded adds nobody twice', async () => {
    const t = setup();
    await t.run();
    // The crash: the cursor write was lost, the page runs again from the old cursor.
    t.state.row = { ...t.state.row, cursorUserId: null };
    await t.run();
    expect(t.queued.size).toBe(100);
    expect([...t.queued.keys()].every((id) => id.startsWith('bc-b1-u'))).toBe(true);
  });

  it('a twin run that read an old cursor never moves it back and adds no next page', async () => {
    const t = setup();
    await t.run(); // cursor u0099
    await t.run(); // cursor u0199
    t.state.staleRead = { ...t.state.row, cursorUserId: 'u0099' }; // a twin read before run 2
    await t.run();
    expect(t.state.row.cursorUserId).toBe('u0199');
    expect(t.pages).toHaveLength(2);
    expect(t.queued.size).toBe(200);
  });

  it('a CANCELLED broadcast queues nothing and schedules nothing', async () => {
    const t = setup();
    t.state.row = { ...t.state.row, status: 'CANCELLED' };
    await t.run();
    expect(t.queued.size).toBe(0);
    expect(t.pages).toHaveLength(0);
  });

  it('inside the quiet hours the page waits until 09:00 Tashkent and stays SENDING', async () => {
    const t = setup(NIGHT);
    await expect(t.run()).rejects.toEqual(new Delayed(10 * 3_600_000 + 1_000));
    expect(t.queued.size).toBe(0);
    expect(t.state.row.status).toBe('SENDING');
  });
});
