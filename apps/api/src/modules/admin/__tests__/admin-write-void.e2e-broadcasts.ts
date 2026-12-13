import { getQueueToken } from '@nestjs/bullmq';
import { QUEUES, type AdminKeyedWritePermission } from '@repo/shared';
import type { Queue } from 'bullmq';
import type { AdminE2e } from './admin-e2e.api';
import { BROADCAST_DRAFT } from './admin-write-void.e2e-table';
import type { LiveBuilder } from './admin-write-void.e2e-live';
import type { adminWriteKit } from './admin-write.e2e-kit';

type WriteKit = ReturnType<typeof adminWriteKit>;

// D-106: the void table's live calls for the five broadcast writes. Every row is a fresh DRAFT
// (tested for the send); before a send every other SENDING row of the table is cancelled (one
// SENDING at a time). Rows and the outbox jobs they queued (tests, first pages) go at the end,
// before the harness deletes the admins (Broadcast.createdById restricts them).

const TEXT_PREFIX = 'Void jadvali';

type Db = ReturnType<AdminE2e['db']>;

/** A DRAFT made in the database (`tested`: testSentAt set, so it may be sent). */
export async function broadcastDraftRow(db: Db, adminId: string, tested = false): Promise<string> {
  const row = await db.broadcast.create({
    data: {
      textUz: `${TEXT_PREFIX} ${String(Date.now())}`,
      textRu: BROADCAST_DRAFT.textRu,
      audience: BROADCAST_DRAFT.audience,
      status: 'DRAFT',
      testSentAt: tested ? new Date() : null,
      createdById: adminId,
    },
    select: { id: true },
  });
  return row.id;
}

export function voidBroadcastCalls(
  t: AdminE2e,
  kit: WriteKit,
): Partial<Record<AdminKeyedWritePermission, LiveBuilder>> {
  const db = () => t.db();
  t.onClose(async () => {
    const rows = await db().broadcast.findMany({
      where: { textUz: { startsWith: TEXT_PREFIX } },
      select: { id: true },
    });
    const ids = new Set(rows.map((row) => row.id));
    const outbox = t.app().get<Queue>(getQueueToken(QUEUES.TG_OUTBOX));
    const jobs = await outbox.getJobs(['waiting', 'delayed', 'prioritized', 'completed', 'failed']);
    for (const job of jobs) {
      const id = job.id ?? '';
      if ([...ids].some((bid) => id.startsWith(`bctest-${bid}-`) || id.startsWith(`bcp-${bid}-`))) {
        await job.remove();
      }
    }
    await db().broadcast.deleteMany({ where: { id: { in: [...ids] } } });
  });
  const draft =
    (tested = false): LiveBuilder =>
    async (who) => ({
      targets: { broadcastId: await broadcastDraftRow(db(), who.admin.id, tested) },
      body: {},
    });
  return {
    'broadcasts.create': () =>
      Promise.resolve({
        targets: {},
        body: BROADCAST_DRAFT,
        extra: () => db().broadcast.count({ where: { textUz: BROADCAST_DRAFT.textUz } }),
      }),
    'broadcasts.update': async (who) => ({
      targets: { broadcastId: await broadcastDraftRow(db(), who.admin.id) },
      body: { ...BROADCAST_DRAFT, textUz: `${TEXT_PREFIX} tahriri` },
    }),
    'broadcasts.test': draft(),
    'broadcasts.send': async (who) => {
      await db().broadcast.updateMany({
        where: { status: 'SENDING', textUz: { startsWith: TEXT_PREFIX } },
        data: { status: 'CANCELLED', finishedAt: new Date() },
      });
      const built = await draft(true)(who);
      // D-106: the send always carries the owner's step-up code, bound to the broadcast.
      const targetId = built.targets.broadcastId;
      if (targetId === undefined) throw new Error('no broadcast draft');
      const otp = await kit.code(who, { action: 'broadcasts.send', targetId });
      return { ...built, body: { otp } };
    },
    'broadcasts.cancel': draft(),
  };
}
