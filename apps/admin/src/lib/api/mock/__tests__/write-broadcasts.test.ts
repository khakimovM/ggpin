import { AdminBroadcastResponseSchema, AdminBroadcastSchema, CSRF_HEADER } from '@repo/shared';
import { beforeEach, describe, expect, it } from 'vitest';
import { SEND_DURATION_MS } from '../broadcasts-views';
import { MOCK_JOURNAL_KEY } from '../mock-journal';
import { MOCK_STATE_KEY, writeMockState } from '../mock-state';
import { createMockTransport } from '../transport';

// The dev mock of the broadcast routes follows the state machine of docs/07 «Rassilka»: a test is
// required after every edit, every send takes the step-up code (D-106), one SENDING at a time,
// two started per Tashkent day, at any hour.

const BASE = 'http://localhost:5000/api/v1';
let clock = Date.parse('2026-12-12T07:00:00Z');
const transport = createMockTransport({ apiBaseUrl: BASE, now: () => new Date(clock) });
let keyNo = 0;

interface Reply {
  status: number;
  body: { data?: unknown; error?: { code: string; details?: unknown } };
}

async function call(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) {
  keyNo += 1;
  const response = await transport({
    method,
    url: `${BASE}${path}`,
    headers: {
      [CSRF_HEADER]: 'csrf',
      'content-type': 'application/json',
      'idempotency-key': `key_broadcast_${String(keyNo).padStart(4, '0')}`,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return response as Reply;
}

const DRAFT = {
  textUz: 'Salom',
  textRu: 'Привет',
  button: null,
  audience: { kind: 'buyers' },
  imageSha256: null,
};

async function create(body: object = DRAFT) {
  const reply = await call('POST', '/admin/broadcasts', body);
  return AdminBroadcastResponseSchema.parse(reply.body.data).broadcast;
}

const step = (id: string, name: string) => call('POST', `/admin/broadcasts/${id}/${name}`, {});
const codeOf = (reply: Reply) => reply.body.error?.details;

/** A send with a fresh code bound to this broadcast. */
async function send(id: string) {
  const issued = await call('POST', '/admin/confirmations', {
    action: 'broadcasts.send',
    targetId: id,
  });
  const { challengeId } = issued.body.data as { challengeId: string };
  return call('POST', `/admin/broadcasts/${id}/send`, { otp: { challengeId, code: '123456' } });
}

beforeEach(() => {
  clock = Date.parse('2026-12-12T07:00:00Z');
  window.sessionStorage.removeItem(MOCK_JOURNAL_KEY);
  window.sessionStorage.removeItem(MOCK_STATE_KEY);
  writeMockState({ signedIn: true, role: 'OWNER', writeScenario: 'ok' });
});

describe('mock broadcasts', () => {
  it('create → send needs a test → test → send → SENDING with progress → DONE', async () => {
    const created = await create();
    expect(created).toMatchObject({ status: 'DRAFT', recipientCount: 5230, testSentAt: null });
    const noCode = await step(created.id, 'send');
    expect(codeOf(noCode)).toEqual({ fields: [{ path: 'otp', code: 'OTP_REQUIRED' }] });
    const early = await send(created.id);
    expect(early.status).toBe(400);
    expect(codeOf(early)).toEqual({
      fields: [{ path: 'broadcast', code: 'BROADCAST_TEST_REQUIRED' }],
    });
    expect((await step(created.id, 'test')).status).toBe(200);
    const sent = AdminBroadcastResponseSchema.parse((await send(created.id)).body.data);
    expect(sent.broadcast.status).toBe('SENDING');
    clock += SEND_DURATION_MS / 2;
    const half = AdminBroadcastSchema.parse(
      (await call('GET', `/admin/broadcasts/${created.id}`)).body.data,
    );
    expect(half.status).toBe('SENDING');
    expect(half.sentCount + half.failCount + half.blockedCount).toBe(2615);
    clock += SEND_DURATION_MS;
    const done = AdminBroadcastSchema.parse(
      (await call('GET', `/admin/broadcasts/${created.id}`)).body.data,
    );
    expect(done).toMatchObject({ status: 'DONE', recipientCount: null });
    expect(codeOf(await step(created.id, 'cancel'))).toEqual({
      fields: [{ path: 'broadcast', code: 'BROADCAST_FINISHED' }],
    });
  });

  it('an edit clears the test; a non-draft refuses edits', async () => {
    const created = await create();
    await step(created.id, 'test');
    const edited = await call('PATCH', `/admin/broadcasts/${created.id}`, {
      ...DRAFT,
      textUz: 'Yangi',
    });
    expect(AdminBroadcastResponseSchema.parse(edited.body.data).broadcast).toMatchObject({
      textUz: 'Yangi',
      testSentAt: null,
    });
    await step(created.id, 'cancel');
    const late = await call('PATCH', `/admin/broadcasts/${created.id}`, DRAFT);
    expect(codeOf(late)).toEqual({ fields: [{ path: 'broadcast', code: 'BROADCAST_NOT_DRAFT' }] });
    const again = AdminBroadcastResponseSchema.parse((await step(created.id, 'cancel')).body.data);
    expect(again).toMatchObject({ applied: false, auditId: null });
  });

  it('a code for another broadcast is CODE_INVALID', async () => {
    const one = await create();
    const other = await create();
    await step(one.id, 'test');
    const issued = await call('POST', '/admin/confirmations', {
      action: 'broadcasts.send',
      targetId: other.id,
    });
    const { challengeId } = issued.body.data as { challengeId: string };
    const wrong = await call('POST', `/admin/broadcasts/${one.id}/send`, {
      otp: { challengeId, code: '123456' },
    });
    expect(wrong.body.error?.code).toBe('CODE_INVALID');
  });

  it('sends at night; refuses a second SENDING, the third start of a day and a long caption', async () => {
    clock = Date.parse('2026-12-12T18:00:00Z'); // 23:00 in Tashkent: no quiet hours (D-106)
    const first = await create();
    await step(first.id, 'test');
    expect((await send(first.id)).status).toBe(200);
    const second = await create();
    await step(second.id, 'test');
    expect(codeOf(await send(second.id))).toEqual({
      fields: [{ path: 'broadcast', code: 'BROADCAST_ALREADY_SENDING' }],
    });
    clock += SEND_DURATION_MS;
    expect((await send(second.id)).status).toBe(200);
    clock += SEND_DURATION_MS;
    const third = await create();
    await step(third.id, 'test');
    expect(codeOf(await send(third.id))).toEqual({
      fields: [{ path: 'broadcast', code: 'BROADCAST_DAILY_LIMIT' }],
    });
    const caption = await call('POST', '/admin/broadcasts', {
      ...DRAFT,
      textRu: 'б'.repeat(1100),
      imageSha256: 'c0ffee'.padEnd(64, '0'),
    });
    expect(codeOf(caption)).toEqual({ fields: [{ path: 'textRu', code: 'CAPTION_TOO_LONG' }] });
    const unknown = await call('POST', '/admin/broadcasts', {
      ...DRAFT,
      imageSha256: 'ab'.repeat(32),
    });
    expect(codeOf(unknown)).toEqual({ fields: [{ path: 'imageSha256', code: 'MEDIA_NOT_FOUND' }] });
  });

  it('answers the audience count and the API 404 for non-owner writes', async () => {
    const reply = await call('GET', '/admin/broadcasts/audience?kind=locale&locale=ru');
    expect(reply.body.data).toEqual({
      audience: { kind: 'locale', locale: 'ru' },
      recipientCount: 5265,
    });
    expect((await call('GET', '/admin/broadcasts/audience?kind=all&days=3')).status).toBe(400);
    writeMockState({ role: 'OPERATOR' });
    expect((await call('GET', '/admin/broadcasts')).status).toBe(200);
    expect((await call('POST', '/admin/broadcasts', DRAFT)).status).toBe(404);
  });
});
