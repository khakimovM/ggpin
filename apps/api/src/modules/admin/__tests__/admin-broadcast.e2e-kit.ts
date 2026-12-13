import { randomUUID } from 'node:crypto';
import { getQueueToken } from '@nestjs/bullmq';
import {
  AdminBroadcastResponseSchema,
  QUEUES,
  TASHKENT_UTC_OFFSET_MINUTES,
  type AdminBroadcastResponse,
} from '@repo/shared';
import type { Queue } from 'bullmq';
import type { AdminE2e, Res } from './admin-e2e.api';
import { dataOf, type Session } from './admin-write.e2e-kit';

// D-106, docs/04 «Rassilka»: helpers of the broadcast API suites on the *_test database.
// Broadcast rows are only ever made by the broadcast suites, so each test starts with none
// (the daily cap and "one SENDING" count every row); the outbox jobs they queued go at the end.

const API = '/api/v1/admin';
const DAY_MINUTES = 24 * 60;

const hhmm = (minute: number): string => {
  const m = ((minute % DAY_MINUTES) + DAY_MINUTES) % DAY_MINUTES;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

/**
 * Quiet hours that start 30 minutes after this run starts and last an hour (Tashkent time): the
 * suite is outside them at real time and inside after `clock.advanceSec(35 * 60)` (the admin
 * session's 1 h idle limit still holds).
 */
export function quietHoursAhead(now = new Date()): string {
  const minute = Math.floor(now.getTime() / 60_000 + TASHKENT_UTC_OFFSET_MINUTES) % DAY_MINUTES;
  return `${hhmm(minute + 30)}-${hhmm(minute + 90)}`;
}

export const DRAFT = {
  textUz: 'BC e2e: yangi aksiya',
  textRu: 'BC e2e: новая акция',
  button: { textUz: 'Ochish', textRu: 'Открыть', url: 'https://ggpin.uz/promo' },
  audience: { kind: 'all' },
  imageSha256: null,
} as const;

export function broadcastKit(t: AdminE2e) {
  const outbox = () => t.app().get<Queue>(getQueueToken(QUEUES.TG_OUTBOX));
  const purge = () => t.db().broadcast.deleteMany({});
  beforeEach(purge);
  t.onClose(async () => {
    const jobs = await outbox().getJobs([
      'waiting',
      'delayed',
      'prioritized',
      'completed',
      'failed',
    ]);
    for (const job of jobs) {
      if (/^(bctest|bcp|bc)-/.test(job.id ?? '')) await job.remove();
    }
    await purge();
  });

  const send = (
    who: Session | null,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: object,
    key: string | null = randomUUID(),
  ): Promise<Res> =>
    t.request(
      method,
      `${API}/${path}`,
      t.spa({
        ...(who === null ? {} : { cookie: who.cookie }),
        ...(key === null || method === 'GET' ? {} : { 'idempotency-key': key }),
      }),
      undefined,
      body,
    );

  const answer = (res: Res): AdminBroadcastResponse => {
    if (res.statusCode !== 200) throw new Error(`broadcast ${String(res.statusCode)} ${res.body}`);
    return AdminBroadcastResponseSchema.parse(dataOf(res));
  };

  const create = async (who: Session, body: object = DRAFT) =>
    answer(await send(who, 'POST', 'broadcasts', body)).broadcast.id;
  const act = (who: Session, id: string, what: 'test' | 'send' | 'cancel', key?: string) =>
    send(who, 'POST', `broadcasts/${id}/${what}`, {}, key);
  /** A draft tested by its owner: it may be sent. */
  const tested = async (who: Session) => {
    const id = await create(who);
    answer(await act(who, id, 'test'));
    return id;
  };
  const job = (id: string) => outbox().getJob(id);
  const audits = (id: string) =>
    t.db().auditLog.findMany({
      where: { targetType: 'Broadcast', targetId: id },
      orderBy: { createdAt: 'asc' },
    });

  return { send, answer, create, act, tested, job, audits };
}

/** `fields` of a 400 VALIDATION_ERROR: `[{ path, code }]`. */
export function fieldsOf(res: Res): unknown {
  return res.json<{ error: { details?: { fields?: unknown } } }>().error.details?.fields;
}
