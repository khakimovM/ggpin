// Broadcast writes of the dev mock (docs/07 «Rassilka», D-72 (11), D-106). Like the API: OWNER
// only; edit, test and send only from DRAFT; send always needs the step-up code, a test after the
// last edit, no other SENDING one, at most BROADCAST_DAILY_MAX started per Tashkent day and a
// non-empty audience, at any hour; cancel from DRAFT or SENDING, a second cancel writes nothing, a
// finished one is refused.
import {
  AdminBroadcastDraftBodySchema,
  AdminBroadcastEmptyBodySchema,
  AdminBroadcastResponseSchema,
  AdminBroadcastSendBodySchema,
  broadcastCaptionProblems,
  mediaPathOf,
  type AdminBroadcast,
  type AdminBroadcastDraftBody,
  type AdminPermission,
} from '@repo/shared';
import { mid } from './data-common';
import { BROADCAST_FIXTURES, mockAudienceCount } from './fixtures-broadcasts';
import { broadcastView, broadcastsView, countersOf, tashkentDay } from './broadcasts-views';
import { readMockState } from './mock-state';
import { fail, ok, type MockReply, type MockRoute } from './router';
import { checkCode, fieldError, writeRoute, type WriteContext } from './write-kit';

/** Started broadcasts per Tashkent day (docs/07 «Rassilka»). */
export const MOCK_BROADCAST_DAILY_MAX = 2;

const refuse = (code: string) => fieldError('broadcast', code);

/** The draft body's own refusals: the caption bound and an unknown picture. */
function draftRule(context: WriteContext<AdminBroadcastDraftBody>): MockReply | null {
  const [tooLong] = broadcastCaptionProblems(context.body);
  if (tooLong !== undefined) return fieldError(tooLong, 'CAPTION_TOO_LONG');
  const sha = context.body.imageSha256;
  if (sha === null) return null;
  const known =
    BROADCAST_FIXTURES.some((one) => one.image?.sha256 === sha) ||
    context.journal.audit.some((row) => row.action === 'MEDIA_UPLOAD' && row.targetId === sha);
  return known ? null : fieldError('imageSha256', 'MEDIA_NOT_FOUND');
}

function imageOf(sha: string | null): AdminBroadcast['image'] {
  if (sha === null) return null;
  const fixture = BROADCAST_FIXTURES.find((one) => one.image?.sha256 === sha)?.image;
  // The mock keeps no picture types: an upload is shown as a PNG path.
  return fixture ?? { sha256: sha, mime: 'image/png', url: mediaPathOf(sha, 'image/png') };
}

function draftFields(body: AdminBroadcastDraftBody) {
  return {
    textUz: body.textUz,
    textRu: body.textRu,
    button: body.button,
    audience: body.audience,
    image: imageOf(body.imageSha256),
  };
}

type Action =
  | 'BROADCAST_CREATE'
  | 'BROADCAST_UPDATE'
  | 'BROADCAST_TEST'
  | 'BROADCAST_SEND'
  | 'BROADCAST_CANCEL';

/** Stores `next`, writes its audit row, answers with the broadcast as read now. */
function saved(context: WriteContext<object>, next: AdminBroadcast, action: Action): MockReply {
  context.journal.broadcasts[next.id] = next;
  context.audit({ action, targetType: 'Broadcast', targetId: next.id, reason: null });
  return ok({
    broadcast: broadcastView(next, context.now),
    auditId: context.auditId,
    applied: true,
  });
}

/** The broadcast of `:id` as read now, or null. */
function current(context: WriteContext<object>): AdminBroadcast | null {
  return (
    broadcastsView(context.now, context.journal).find((one) => one.id === context.params.id) ?? null
  );
}

function sendRule(context: WriteContext<object>, target: AdminBroadcast): MockReply | null {
  if (target.testSentAt === null) return refuse('BROADCAST_TEST_REQUIRED');
  const all = broadcastsView(context.now, context.journal);
  if (all.some((one) => one.status === 'SENDING')) return refuse('BROADCAST_ALREADY_SENDING');
  const today = tashkentDay(context.now.toISOString());
  const started = all.filter(
    (one) => one.startedAt !== null && tashkentDay(one.startedAt) === today,
  );
  if (started.length >= MOCK_BROADCAST_DAILY_MAX) return refuse('BROADCAST_DAILY_LIMIT');
  if (mockAudienceCount(target.audience, readMockState().scenario === 'empty') === 0) {
    return refuse('BROADCAST_EMPTY_AUDIENCE');
  }
  return null;
}

function step(
  name: 'test' | 'cancel',
  permission: AdminPermission,
  run: (context: WriteContext<object>, target: AdminBroadcast) => MockReply,
): MockRoute {
  return writeRoute({
    pattern: `/admin/broadcasts/:id/${name}`,
    permission,
    body: AdminBroadcastEmptyBodySchema,
    response: AdminBroadcastResponseSchema,
    run: (context) => {
      const target = current(context);
      return target === null ? fail('NOT_FOUND') : run(context, target);
    },
  });
}

const now = (context: WriteContext<object>) => context.now.toISOString();

/** A send whose code was accepted: the API's refusals, then SENDING. */
function started(context: WriteContext<object>, target: AdminBroadcast): MockReply {
  if (target.status !== 'DRAFT') return refuse('BROADCAST_NOT_DRAFT');
  const refused = sendRule(context, target);
  if (refused !== null) return refused;
  const at = now(context);
  const next: AdminBroadcast = {
    ...target,
    status: 'SENDING',
    recipientCount: mockAudienceCount(target.audience, false),
    startedAt: at,
    updatedAt: at,
  };
  return saved(context, next, 'BROADCAST_SEND');
}

export const broadcastWriteRoutes: readonly MockRoute[] = [
  writeRoute({
    pattern: '/admin/broadcasts',
    permission: 'broadcasts.create',
    body: AdminBroadcastDraftBodySchema,
    response: AdminBroadcastResponseSchema,
    run: (context) => {
      const refused = draftRule(context);
      if (refused !== null) return refused;
      const at = now(context);
      const id = mid('bcst', 100 + Object.keys(context.journal.broadcasts).length);
      const next: AdminBroadcast = {
        id,
        status: 'DRAFT',
        ...draftFields(context.body),
        ...countersOf(0),
        recipientCount: null,
        testSentAt: null,
        startedAt: null,
        finishedAt: null,
        createdAt: at,
        updatedAt: at,
        createdBy: context.admin,
      };
      return saved(context, next, 'BROADCAST_CREATE');
    },
  }),
  {
    ...writeRoute({
      pattern: '/admin/broadcasts/:id',
      permission: 'broadcasts.update',
      body: AdminBroadcastDraftBodySchema,
      response: AdminBroadcastResponseSchema,
      run: (context) => {
        const target = current(context);
        if (target === null) return fail('NOT_FOUND');
        if (target.status !== 'DRAFT') return refuse('BROADCAST_NOT_DRAFT');
        const refused = draftRule(context);
        if (refused !== null) return refused;
        const next = {
          ...target,
          ...draftFields(context.body),
          testSentAt: null,
          updatedAt: now(context),
        };
        return saved(context, next, 'BROADCAST_UPDATE');
      },
    }),
    method: 'PATCH',
  },
  step('test', 'broadcasts.test', (context, target) => {
    if (target.status !== 'DRAFT') return refuse('BROADCAST_NOT_DRAFT');
    return saved(
      context,
      { ...target, testSentAt: now(context), updatedAt: now(context) },
      'BROADCAST_TEST',
    );
  }),
  writeRoute({
    pattern: '/admin/broadcasts/:id/send',
    permission: 'broadcasts.send',
    body: AdminBroadcastSendBodySchema,
    response: AdminBroadcastResponseSchema,
    run: (context) => {
      const target = current(context);
      if (target === null) return fail('NOT_FOUND');
      const confirmation = { action: 'broadcasts.send' as const, targetId: target.id };
      return checkCode(context, { required: true, confirmation }) ?? started(context, target);
    },
  }),
  step('cancel', 'broadcasts.cancel', (context, target) => {
    if (target.status === 'DONE') return refuse('BROADCAST_FINISHED');
    if (target.status === 'CANCELLED') {
      return ok({ broadcast: target, auditId: null, applied: false });
    }
    const at = now(context);
    const next: AdminBroadcast = {
      ...target,
      status: 'CANCELLED',
      recipientCount: null,
      finishedAt: at,
      updatedAt: at,
    };
    return saved(context, next, 'BROADCAST_CANCEL');
  }),
];
