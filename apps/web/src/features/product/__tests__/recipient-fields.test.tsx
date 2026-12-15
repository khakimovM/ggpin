import type { ProductInput } from '@repo/shared';
import { act, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import {
  canonicalInput,
  INITIAL_RECIPIENT,
  recipientReducer,
  type RecipientAction,
  type RecipientState,
} from '../recipient-machine';
import { answerFor, heldApi, setupHook } from './recipient-hook-kit';

// A product with several fields: the recipient is all of them together.

const validateRecipient = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api/recipients', () => ({ validateRecipient }));

// The machine does not care about a field's type: usernames stand in for an id and a zone here (the
// real digits form is in ProductScreen.game.test.tsx).
const FIELDS: ProductInput = [
  { key: 'playerId', type: 'tgUsername', label: 'fields.tgUsername' },
  { key: 'zone', type: 'tgUsername', label: 'fields.tgUsername' },
];
const INPUT = { playerId: 'player_1', zone: 'zone_1' };
const RESPONSE = answerFor('Aziz');

const run = (actions: RecipientAction[], from: RecipientState = INITIAL_RECIPIENT) =>
  actions.reduce((state, action) => recipientReducer(FIELDS, state, action), from);
const checking = () =>
  run([
    { type: 'edit', key: 'playerId', value: 'player_1' },
    { type: 'edit', key: 'zone', value: 'zone_1' },
    { type: 'checking' },
  ]);

describe('several recipient fields', () => {
  it('there is nothing to check until every field is filled in', () => {
    expect(canonicalInput(FIELDS, { playerId: 'player_1' })).toBeNull();
    expect(canonicalInput(FIELDS, { ...INPUT, playerId: ' Player_1' })).toEqual(INPUT);
  });

  it.each(['playerId', 'zone'])('changing only %s drops the confirmation', (key) => {
    const confirmed = run(
      [{ type: 'found', input: INPUT, response: RESPONSE }, { type: 'confirm' }],
      checking(),
    );
    expect(confirmed.phase).toBe('confirmed');
    expect(run([{ type: 'edit', key, value: 'another' }], confirmed)).toEqual({
      ...INITIAL_RECIPIENT,
      values: { ...INPUT, [key]: 'another' },
    });
  });

  it('an answer that differs in one field is ignored', () => {
    const waiting = checking();
    const input = { ...INPUT, zone: 'zone_2' };
    expect(run([{ type: 'found', input, response: RESPONSE }], waiting)).toBe(waiting);
  });

  it('the hook sends every value under its own key', async () => {
    validateRecipient.mockResolvedValue(RESPONSE);
    const { result } = setupHook(undefined, FIELDS);
    act(() => result.current.setValue('playerId', 'player_1'));
    act(() => result.current.setValue('zone', 'zone_1'));
    act(() => result.current.check());
    await waitFor(() => expect(result.current.state.phase).toBe('found'));
    expect(validateRecipient.mock.calls[0]?.[0]).toEqual({ productId: 'p_stars', input: INPUT });
  });

  it('the second field away and back: the old answer is not taken for the new check', async () => {
    const api = heldApi(validateRecipient);
    const { result } = setupHook(undefined, FIELDS);
    act(() => result.current.setValue('playerId', 'player_1'));
    act(() => result.current.setValue('zone', 'zone_1'));
    act(() => result.current.check());
    await waitFor(() => expect(api.pending).toHaveLength(1));
    act(() => result.current.setValue('zone', 'zone_2'));
    act(() => result.current.setValue('zone', 'zone_1'));
    act(() => result.current.check());
    await act(async () => {
      api.pending[0]?.resolve(RESPONSE);
      await Promise.resolve();
    });
    expect(result.current.state).toMatchObject({ phase: 'checking', token: null });
  });
});
