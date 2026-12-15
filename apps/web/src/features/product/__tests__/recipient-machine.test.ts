import type { ValidateRecipientResponse } from '@repo/shared';
import { describe, expect, it } from 'vitest';
import {
  canonicalInput,
  INITIAL_RECIPIENT,
  phaseForFailure,
  recipientReducer,
  sameRecipient,
  type RecipientAction,
  type RecipientState,
} from '../recipient-machine';
import { retryDelaySec } from '../retry-delay';
import { USERNAME_FIELDS } from './recipient-hook-kit';

const TOKEN = 'a'.repeat(43);
const RESPONSE: ValidateRecipientResponse = {
  recipientToken: TOKEN,
  displayName: 'Aziz',
  warnings: [],
};

const run = (actions: RecipientAction[], from: RecipientState = INITIAL_RECIPIENT) =>
  actions.reduce((state, action) => recipientReducer(USERNAME_FIELDS, state, action), from);

const AZIZ = { username: 'aziz_k' };
const edit = (value: string): RecipientAction => ({ type: 'edit', key: 'username', value });
const canonical = (typed: string) => canonicalInput(USERNAME_FIELDS, { username: typed });
const same = (a: string, b: string) =>
  sameRecipient(USERNAME_FIELDS, { username: a }, { username: b });

const checking = () => run([edit('aziz_k'), { type: 'checking' }]);
const found = () => run([{ type: 'found', input: AZIZ, response: RESPONSE }], checking());
const confirmed = () => run([{ type: 'confirm' }], found());

describe('username: the shared canonical form', () => {
  it('drops the spaces and ONE @, and lower-cases (the server does the same)', () => {
    expect(canonical(' @Aziz_K ')).toEqual(AZIZ);
    expect(canonical('AZIZ_K')).toEqual(AZIZ);
  });

  it('follows the Telegram format: 5-32 characters, starts with a letter; else null', () => {
    expect(canonical('aziz_k')).toEqual(AZIZ);
    expect(canonical('@@aziz')).toBeNull();
    expect(canonical('dk')).toBeNull();
    expect(canonical('1azizk')).toBeNull();
    expect(canonical('a'.repeat(33))).toBeNull();
    expect(canonical('aziz-k')).toBeNull();
  });

  it('two spellings of one user are the same recipient; nothing invalid is', () => {
    expect(same('Aziz_K', ' @aziz_k')).toBe(true);
    expect(same('aziz_k', 'aziz_kk')).toBe(false);
    expect(same('dk', 'dk')).toBe(false);
  });
});

describe('the happy path', () => {
  it('idle -> checking -> found -> confirmed, with the token only once found', () => {
    expect(INITIAL_RECIPIENT.token).toBeNull();
    expect(checking().phase).toBe('checking');
    expect(checking().token).toBeNull();
    expect(found()).toMatchObject({ phase: 'found', token: TOKEN });
    expect(found().found).toEqual({ displayName: 'Aziz', photoUrl: undefined, warnings: [] });
    expect(confirmed()).toMatchObject({ phase: 'confirmed', token: TOKEN });
  });

  it('keeps the warnings from found into confirmed, and drops them on an edit or a reset', () => {
    const warnings = [{ code: 'PREMIUM_EXTENDS', message: 'warnings.premiumExtends' }];
    const withWarning = run(
      [{ type: 'found', input: AZIZ, response: { ...RESPONSE, warnings } }, { type: 'confirm' }],
      checking(),
    );
    expect(withWarning.phase).toBe('confirmed');
    expect(withWarning.found?.warnings).toEqual(warnings);
    expect(run([{ type: 'reset' }], withWarning).found).toBeNull();
    expect(run([edit('other_user')], withWarning).found).toBeNull();
    // Another spelling of the same person is no edit: the warning stays with the confirmation.
    expect(run([edit(' @Aziz_K')], withWarning).found?.warnings).toEqual(warnings);
  });
});

describe('every error code of /recipients/validate', () => {
  const cases: Array<[Parameters<typeof phaseForFailure>[0], string]> = [
    ['RECIPIENT_NOT_FOUND', 'notfound'],
    ['RECIPIENT_INVALID', 'invalid'],
    ['VALIDATION_ERROR', 'invalid'],
    ['RECIPIENT_HAS_PREMIUM', 'blocked'],
    ['RECIPIENT_CHECK_UNAVAILABLE', 'down'],
    ['RATE_LIMITED', 'busy'],
    ['PRODUCT_UNAVAILABLE', 'down'],
    ['INTERNAL_ERROR', 'down'],
    ['NETWORK', 'down'],
  ];
  it.each(cases)('%s -> %s, and no token', (code, phase) => {
    const next = run([{ type: 'failed', input: AZIZ, code, at: 0 }], checking());
    expect(next.phase).toBe(phase);
    expect(next.token).toBeNull();
    expect(next.found).toBeNull();
  });

  it('keeps the typed username so it can be corrected', () => {
    expect(
      run([{ type: 'failed', input: AZIZ, code: 'RECIPIENT_NOT_FOUND', at: 0 }], checking()).values,
    ).toEqual(AZIZ);
  });
});

describe('invariant 8: nothing is confirmed without the server', () => {
  it('a confirm without a found recipient does nothing', () => {
    expect(run([{ type: 'confirm' }], checking()).phase).toBe('checking');
    expect(run([{ type: 'confirm' }]).phase).toBe('idle');
  });

  it('an answer that arrives when no check is waiting is ignored', () => {
    const edited = run([edit('someone_else')], found());
    expect(run([{ type: 'found', input: AZIZ, response: RESPONSE }], edited)).toBe(edited);
    expect(run([{ type: 'failed', input: AZIZ, code: 'RECIPIENT_NOT_FOUND', at: 0 }], edited)).toBe(
      edited,
    );
  });

  it('while checking, an answer about another name than the one in the field is ignored', () => {
    const waiting = checking();
    expect(
      run([{ type: 'found', input: { username: 'someone_else' }, response: RESPONSE }], waiting),
    ).toBe(waiting);
    expect(
      run(
        [
          {
            type: 'failed',
            input: { username: 'someone_else' },
            code: 'RECIPIENT_NOT_FOUND',
            at: 0,
          },
        ],
        waiting,
      ),
    ).toBe(waiting);
  });

  it('editing the username drops the confirmation and the token', () => {
    const next = run([edit('aziz_kk')], confirmed());
    expect(next).toMatchObject({
      phase: 'idle',
      values: { username: 'aziz_kk' },
      token: null,
      found: null,
    });
  });

  it('typing the same text again keeps the confirmation', () => {
    const before = confirmed();
    expect(run([edit('aziz_k')], before)).toBe(before);
  });

  it('Aziz_K -> aziz_k is not an edit: same person, same token; the field keeps the typing', () => {
    const before = run([
      edit('Aziz_K'),
      { type: 'checking' },
      { type: 'found', input: AZIZ, response: RESPONSE },
      { type: 'confirm' },
    ]);
    const next = run([edit('aziz_k')], before);
    expect(next).toMatchObject({
      phase: 'confirmed',
      token: TOKEN,
      values: { username: 'aziz_k' },
    });
    expect(next.found).toEqual(before.found);
  });

  it('an edit to an invalid spelling is an edit (nothing to compare with)', () => {
    expect(run([edit('@@aziz_k')], confirmed())).toMatchObject({
      phase: 'idle',
      token: null,
    });
  });

  it('"change" goes back to idle with the username kept and the token gone', () => {
    expect(run([{ type: 'reset' }], confirmed())).toMatchObject({
      phase: 'idle',
      values: { username: 'aziz_k' },
      token: null,
    });
  });

  it('a malformed username is "invalid" without any request step', () => {
    const next = run([edit('dk'), { type: 'invalid' }]);
    expect(next).toMatchObject({ phase: 'invalid', token: null });
  });

  it('expire() turns a confirmation into "look up again", the username kept', () => {
    expect(run([{ type: 'expire' }], confirmed())).toEqual({
      ...INITIAL_RECIPIENT,
      phase: 'expired',
      values: { username: 'aziz_k' },
    });
  });

  it('expire() does nothing unless a recipient is confirmed', () => {
    for (const state of [INITIAL_RECIPIENT, checking(), found()]) {
      expect(run([{ type: 'expire' }], state)).toBe(state);
    }
  });

  it('from "expired" an edit starts over, and a new check goes the normal way', () => {
    const expired = run([{ type: 'expire' }], confirmed());
    expect(run([edit('other_user')], expired)).toMatchObject({
      phase: 'idle',
      values: { username: 'other_user' },
    });
    expect(
      run([{ type: 'checking' }, { type: 'found', input: AZIZ, response: RESPONSE }], expired),
    ).toMatchObject({
      phase: 'found',
      token: TOKEN,
    });
  });

  it('a 429 remembers when the next check is allowed; other failures do not', () => {
    const limited = run(
      [{ type: 'failed', input: AZIZ, code: 'RATE_LIMITED', at: 1_000, retryAfterSec: 7 }],
      checking(),
    );
    expect(limited).toMatchObject({ phase: 'busy', retryAt: 8_000 });
    expect(
      run([{ type: 'failed', input: AZIZ, code: 'NETWORK', at: 1_000 }], checking()).retryAt,
    ).toBeNull();
    expect(run([{ type: 'checking' }], limited).retryAt).toBeNull();
  });
});

describe('busy (429 RATE_LIMITED)', () => {
  it('Retry-After missing or not a number: the default wait; out of range: clamped', () => {
    const at = 10_000;
    // No header, or one that is not a number: the default of retryDelaySec (5 s).
    for (const retryAfterSec of [undefined, Number.NaN, Number.POSITIVE_INFINITY]) {
      const next = run(
        [{ type: 'failed', input: AZIZ, code: 'RATE_LIMITED', at, retryAfterSec }],
        checking(),
      );
      expect(next).toMatchObject({ phase: 'busy', retryAt: at + retryDelaySec(undefined) * 1000 });
      expect(next.retryAt).toBe(15_000);
    }
    // A number outside 1..60 s is clamped, never zero (no instant retry loop) and never a day.
    const clamp = (retryAfterSec: number) =>
      run([{ type: 'failed', input: AZIZ, code: 'RATE_LIMITED', at, retryAfterSec }], checking())
        .retryAt;
    expect(clamp(0)).toBe(11_000);
    expect(clamp(-3)).toBe(11_000);
    expect(clamp(3600)).toBe(70_000);
  });

  it('an edit after busy goes back to idle and forgets the wait', () => {
    const busy = run(
      [{ type: 'failed', input: AZIZ, code: 'RATE_LIMITED', at: 0, retryAfterSec: 9 }],
      checking(),
    );
    expect(run([edit('other_user')], busy)).toEqual({
      ...INITIAL_RECIPIENT,
      values: { username: 'other_user' },
    });
  });
});
