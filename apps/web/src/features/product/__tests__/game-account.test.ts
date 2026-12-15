import { describe, expect, it } from 'vitest';
import { accountText, fieldProblem, splitAccount, splitTypedAccount } from '../game-account';

const FIELD = { key: 'playerId', type: 'digits', label: 'fields.userId', min: 6, max: 12 } as const;

describe('splitting "12345678 (1234)"', () => {
  it.each(['12345678 (1234)', '12345678(1234)', ' ID: 12345678 ( 1234 )\n', 'id 12345678 (1234)'])(
    'splits %j',
    (text) => expect(splitAccount(text)).toEqual(['12345678', '1234']),
  );

  it('keeps leading zeros: an id is text', () => {
    expect(splitAccount('00123456 (0012)')).toEqual(['00123456', '0012']);
  });

  it.each([
    '123456781234',
    '12345678 1234',
    '12345678 (1234',
    '12345678 (1234) SardorPRO',
    '12 345 678 (1234)',
    '12345678 (1234) (5)',
    '１２３４５６７８ (1234)',
    `12345678 ${' '.repeat(200)}(1234)`,
  ])('leaves %j alone', (text) => expect(splitAccount(text)).toBeNull());

  it('text inserted without a paste event splits only when it is the whole value', () => {
    expect(splitTypedAccount('', '12345678 (1234)')).toEqual(['12345678', '1234']);
    expect(splitTypedAccount('12345678 (1234', '12345678 (1234)')).toEqual(['12345678', '1234']);
    // "99" was there before: 9912345678 is nobody's id.
    expect(splitTypedAccount('99', '9912345678 (1234)')).toBeNull();
  });
});

describe('one value', () => {
  it.each([
    ['123456', null],
    [' 123456 ', null],
    ['12345', 'length'],
    ['', 'length'],
    ['1234567890123', 'length'],
    ['1234 5678', 'notDigits'],
    ['12345678 (1234)', 'notDigits'],
    ['１２３４５６', 'notDigits'],
  ] as const)('%j: %s', (raw, problem) => expect(fieldProblem(FIELD, raw)).toBe(problem));

  it('is written in the form’s order', () => {
    expect(accountText(['5123456789'])).toBe('5123456789');
    expect(accountText(['12345678', '1234'])).toBe('12345678 (1234)');
  });
});
