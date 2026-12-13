// Broadcasts (docs/07 «Rassilka», D-72 (11), D-106): every role reads; OWNER composes, tests on
// itself, sends and cancels. Writes carry the registry's Idempotency-Key (the CSRF header is added
// by http.ts); every answer is parsed with the shared schema.
import {
  AdminBroadcastAudienceResponseSchema,
  AdminBroadcastResponseSchema,
  AdminBroadcastRowSchema,
  AdminBroadcastSchema,
  type AdminBroadcastDraftBody,
  type AdminBroadcastSendBody,
  type BroadcastAudience,
} from '@repo/shared';
import { apiFetch, apiFetchList } from './client';
import type { Query } from './reads';

const id = (value: string) => encodeURIComponent(value);

/** The registry target of a new broadcast (no id exists before the create). */
export const BROADCAST_CREATE_TARGET = 'broadcasts';

export const listBroadcasts = (query: Query, signal?: AbortSignal) =>
  apiFetchList(
    { path: '/admin/broadcasts', query, group: 'broadcasts', signal },
    AdminBroadcastRowSchema,
  );

export const getBroadcast = (broadcastId: string, signal?: AbortSignal) =>
  apiFetch(
    { path: `/admin/broadcasts/${id(broadcastId)}`, group: 'broadcasts', signal },
    AdminBroadcastSchema,
  );

/** The audience as the query fields of `GET /admin/broadcasts/audience`. */
export function audienceQuery(audience: BroadcastAudience): Query {
  if (audience.kind === 'locale') return { kind: audience.kind, locale: audience.locale };
  if (audience.kind === 'active') return { kind: audience.kind, days: audience.days };
  return { kind: audience.kind };
}

export const getBroadcastAudience = (audience: BroadcastAudience, signal?: AbortSignal) =>
  apiFetch(
    {
      path: '/admin/broadcasts/audience',
      query: audienceQuery(audience),
      group: 'broadcasts',
      signal,
    },
    AdminBroadcastAudienceResponseSchema,
  );

export const createBroadcast = (body: AdminBroadcastDraftBody, idempotencyKey: string) =>
  apiFetch(
    { method: 'POST', path: '/admin/broadcasts', body, idempotencyKey, group: 'broadcasts' },
    AdminBroadcastResponseSchema,
  );

/** Replaces every field of the draft; the server clears `testSentAt`. */
export const updateBroadcast = (
  broadcastId: string,
  body: AdminBroadcastDraftBody,
  idempotencyKey: string,
) =>
  apiFetch(
    {
      method: 'PATCH',
      path: `/admin/broadcasts/${id(broadcastId)}`,
      body,
      idempotencyKey,
      group: 'broadcasts',
    },
    AdminBroadcastResponseSchema,
  );

export type BroadcastStep = 'test' | 'send' | 'cancel';

/**
 * `POST /admin/broadcasts/:id/test|send|cancel`: test and cancel with the empty body, send with
 * the owner's step-up answer (D-106).
 */
export const broadcastStep = (
  broadcastId: string,
  step: BroadcastStep,
  idempotencyKey: string,
  body: AdminBroadcastSendBody = {},
) =>
  apiFetch(
    {
      method: 'POST',
      path: `/admin/broadcasts/${id(broadcastId)}/${step}`,
      body,
      idempotencyKey,
      group: 'broadcasts',
    },
    AdminBroadcastResponseSchema,
  );
