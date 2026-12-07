import {
  LINK_EXPIRY_RESERVE_SEC,
  LINK_SIGN_DELAY_RESERVE_SEC,
  linkMinValiditySec,
  linkStillValid,
} from '../ton-tokens';

// S8 round 2 (CR #1 / SA H-1): the two numbers of the payee-deadline rule.

describe('linkStillValid (checked under the row locks before sign)', () => {
  const validUntil = 1_000_000;

  it('signs only while valid_until + lag + the reserve fits the deadline (<=, the boundary)', () => {
    const exact = validUntil + LINK_EXPIRY_RESERVE_SEC;
    expect(linkStillValid(validUntil, 0, exact)).toBe(true);
    expect(linkStillValid(validUntil, 0, exact - 1)).toBe(false);
    expect(linkStillValid(validUntil, 0, exact + 1)).toBe(true);
  });

  it('a database AHEAD of the chain eats into the deadline', () => {
    const exact = validUntil + LINK_EXPIRY_RESERVE_SEC;
    expect(linkStillValid(validUntil, 5, exact + 5)).toBe(true);
    expect(linkStillValid(validUntil, 5, exact + 4)).toBe(false);
  });

  it('a negative lag (the chain ahead) never buys extra time', () => {
    const exact = validUntil + LINK_EXPIRY_RESERVE_SEC;
    expect(linkStillValid(validUntil, -100, exact - 1)).toBe(false);
    expect(linkStillValid(validUntil, -100, exact)).toBe(true);
  });
});

describe('linkMinValiditySec (what prepare asks of a fresh link)', () => {
  it('is TON_SEND_VALID_SEC + the sign delay reserve + the clock reserve', () => {
    expect(linkMinValiditySec(60)).toBe(60 + LINK_SIGN_DELAY_RESERVE_SEC + LINK_EXPIRY_RESERVE_SEC);
    expect(linkMinValiditySec(300)).toBe(360);
  });

  it('a link that passed prepare still passes the signing check after the sign delay', () => {
    const sendValidSec = 60;
    const preparedAt = 2_000_000;
    const link = preparedAt + linkMinValiditySec(sendValidSec);
    // Signed LINK_SIGN_DELAY_RESERVE_SEC later on a chain in step with the database.
    const signAt = preparedAt + LINK_SIGN_DELAY_RESERVE_SEC;
    expect(linkStillValid(signAt + sendValidSec, 0, link)).toBe(true);
    expect(linkStillValid(signAt + 1 + sendValidSec, 0, link)).toBe(false);
  });
});
