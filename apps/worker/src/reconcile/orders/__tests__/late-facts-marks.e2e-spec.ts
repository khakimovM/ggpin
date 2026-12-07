import { LATE_WATCH_WINDOW_MS, notifyJobId } from '@repo/shared';
import { rowsOf, tonFactOf } from '../../../ton/__tests__/ton-e2e.fixtures';
import { useTonE2e } from '../../../ton/__tests__/ton-e2e.harness';
import { liveHoldsSeqno, resignedSamePayload } from '../../../ton/__tests__/ton-late.e2e-kit';
import { noticeJob, type TonNotice } from '../../../ton/ton-notices';
import { HINT_REPEAT_MAX_AGE_MS } from '../late-hint-repeats';
import { failFirstAdd, lateStepOf } from './late-facts.e2e-kit';

// SA M-1 (S8 r7) on the real database: a late CONFIRMED that a unique index refused is kept as a
// `late` SEQNO_HELD mark on the EXPIRED transfer, and its `tonLateConfirmed` goes out right after
// that commit. When that one enqueue is lost (Redis away), the late-facts step queues the alert
// again from the kept mark under the SAME job id on every lap, like a late CONFIRMED one: the
// one-payload index (a same-payload re-sign is CONFIRMED too: maybe paid twice) and the seqno
// index alike. BullMQ keeps one job per id; the repeats stop with the watch and the dedupe window.

const t = useTonE2e();

const lateConfirmed = (transferId: string): TonNotice => ({
  kind: 'ALERT',
  alert: 'tonLateConfirmed',
  refId: transferId,
});

const SCENARIOS = {
  payloadHash: async () => {
    const made = await resignedSamePayload(t);
    return { ...made, uniqueOn: 'payloadHash' };
  },
  seqno: async () => ({ ...(await liveHoldsSeqno(t)), uniqueOn: undefined }),
} as const;

describe('LateFactsStep: the alert of a kept SEQNO_HELD mark is queued again (SA M-1)', () => {
  it.each(Object.keys(SCENARIOS) as (keyof typeof SCENARIOS)[])(
    'refused on the %s index, the first enqueue lost: queued again under the same id',
    async (index) => {
      const { fixture, firstId, uniqueOn } = await SCENARIOS[index]();
      const alert = lateConfirmed(firstId);
      const failer = failFirstAdd(t, notifyJobId(noticeJob(alert)));
      try {
        const step = lateStepOf(t);
        const nowMs = Date.now();
        // The scan finds T1, the index refuses it, the mark is kept; the alert's add right after
        // the commit fails, and the same tick's mark walk queues it again.
        expect((await step.run({ nowMs })).counts).toMatchObject({ guardRefused: 1 });
        const marked = await rowsOf(t.db, fixture);
        expect(marked.transfer?.status).toBe('EXPIRED');
        expect(tonFactOf(marked.attempt.response, 'late')).toMatchObject({
          outcome: 'SEQNO_HELD',
          ...(uniqueOn === undefined ? {} : { uniqueOn }),
        });
        expect(failer.adds()).toBe(2);
        await t.expectJobs([alert]);
        // The next tick looks at nothing again and adds the same id once more: one job is kept.
        const again = await step.run({ nowMs });
        expect(again.counts['guardRefused']).toBeUndefined();
        expect(failer.adds()).toBe(3);
        await t.expectJobs([alert]);
        // Past the watch (72 h from the transfer and from the mark's write): no more repeats.
        await t.dropJobs([alert]);
        await step.run({ nowMs: nowMs + LATE_WATCH_WINDOW_MS + 60_000 });
        expect(failer.adds()).toBe(3);
        await t.expectNoJob(alert);
      } finally {
        failer.restore();
      }
    },
  );

  it("the watch runs from the mark's write too (F10 rule), never past the notify dedupe window", async () => {
    const { firstId } = await liveHoldsSeqno(t);
    const alert = lateConfirmed(firstId);
    const step = lateStepOf(t);
    await step.run({ nowMs: Date.now() });
    await t.expectJobs([alert]);
    // The transfer is made older (tests only, guards off); its attempt keeps the mark's write time.
    const ageTo = (ms: number) =>
      t.db.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        await tx.$executeRaw`UPDATE "TonTransfer" SET "createdAt" = ${new Date(Date.now() - ms)} WHERE "id" = ${firstId}`;
      });
    const failer = failFirstAdd(t, notifyJobId(noticeJob(alert)), false);
    try {
      // 73 h old, the mark written just now: still queued again (watched from the mark's write).
      await ageTo(LATE_WATCH_WINDOW_MS + 3_600_000);
      await step.run({ nowMs: Date.now() });
      expect(failer.adds()).toBe(1);
      // Older than the notify dedupe less a day: never again, even with the mark this fresh.
      await t.dropJobs([alert]);
      await ageTo(HINT_REPEAT_MAX_AGE_MS + 60_000);
      await step.run({ nowMs: Date.now() });
      expect(failer.adds()).toBe(1);
      await t.expectNoJob(alert);
    } finally {
      failer.restore();
    }
  });
});
