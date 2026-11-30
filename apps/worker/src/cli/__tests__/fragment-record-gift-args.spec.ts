import path from 'node:path';
import { FAKE, OWNER_WALLET } from '../../adapters/fragment/__tests__/fragment-fakes';
import { GIFT, giftSecretForms } from '../../adapters/fragment/__tests__/gift-fakes';
import { HOLDER } from '../../adapters/fragment/__tests__/premium-fakes';
import { FRAGMENT_RECORD_USAGE, parseFragmentRecordArgs } from '../fragment-record-args';
import { expectClean, runRecorder, useTempFolder } from './record-harness';

// --gift-recipient: another account that agreed to have the purchase steps prepared for it. The
// arguments are checked before any request; error messages name options, never values.

const CTX = { home: path.resolve('/home/x'), cwd: path.resolve('/home/x'), now: new Date(0) };
const BASE = ['--cookies', 'c.txt', '--username', 'owner_one', '--telegram-id', '700100200'];
const CONFIRM = [
  '--confirm-no-payment',
  '--wallet',
  OWNER_WALLET,
  '--name',
  'Owner One',
  '--phone',
  FAKE.phone,
];
const GIFT_ARGS = ['--gift-recipient', GIFT.username, '--gift-recipient-name', GIFT.name];
const parse = (extra: string[]) => () => parseFragmentRecordArgs([...BASE, ...extra], CTX);

function messageOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    return String(error);
  }
  return '';
}

describe('--gift-recipient arguments', () => {
  it('without the option: no gift field at all (the result is as before)', () => {
    const args = parse(CONFIRM)();
    expect(args).not.toHaveProperty('giftRecipient');
    expect(args).not.toHaveProperty('giftRecipientNames');
  });

  it('reads the gift recipient (with or without @) and its names (the name repeats)', () => {
    const args = parse([
      ...CONFIRM,
      '--gift-recipient',
      `@${GIFT.username}`,
      '--gift-recipient-name',
      ` ${GIFT.name} `,
      '--gift-recipient-name',
      'Sardor',
    ])();
    expect(args.giftRecipient).toBe(GIFT.username);
    expect(args.giftRecipientNames).toEqual([GIFT.name, 'Sardor']);
  });

  it('refuses the gift steps without --confirm-no-payment', () => {
    expect(parse(GIFT_ARGS)).toThrow('--gift-recipient needs --confirm-no-payment');
  });

  it('refuses a name without a recipient, a recipient without a name, and a short name', () => {
    expect(parse([...CONFIRM, '--gift-recipient-name', GIFT.name])).toThrow(
      '--gift-recipient-name needs --gift-recipient',
    );
    expect(parse([...CONFIRM, '--gift-recipient', GIFT.username])).toThrow(
      '--gift-recipient needs --gift-recipient-name',
    );
    expect(
      parse([...CONFIRM, '--gift-recipient', GIFT.username, '--gift-recipient-name', 'Sa']),
    ).toThrow('--gift-recipient-name is too short');
    expect(parse([...CONFIRM, ...GIFT_ARGS, '--gift-recipient-name', ' Ab '])).toThrow(
      '--gift-recipient-name is too short',
    );
  });

  it('refuses the owner as gift recipient (any case, with @) and a malformed username', () => {
    for (const owner of ['owner_one', '@Owner_One', 'OWNER_ONE']) {
      expect(
        parse([...CONFIRM, '--gift-recipient', owner, '--gift-recipient-name', 'Abc']),
      ).toThrow('--gift-recipient must be another account than --username');
    }
    for (const bad of ['no', '1abcde', 'has space', 'a'.repeat(40), '']) {
      expect(parse([...CONFIRM, '--gift-recipient', bad, '--gift-recipient-name', 'Abc'])).toThrow(
        '--gift-recipient must be a Telegram username',
      );
    }
  });

  it('refuses --recipient-age-check with --gift-recipient (no value in the message)', () => {
    const fn = parse([...CONFIRM, ...GIFT_ARGS, '--recipient-age-check']);
    expect(fn).toThrow('--recipient-age-check cannot be used with --gift-recipient');
    expectClean(messageOf(fn), giftSecretForms());
    expect(parse([...CONFIRM, '--recipient-age-check'])().recipientAgeCheck).toBe(true);
  });

  it('allows the same account as --premium-holder', () => {
    const args = parse([
      ...CONFIRM,
      '--premium-holder',
      HOLDER.username,
      '--premium-holder-name',
      HOLDER.name,
      '--gift-recipient',
      HOLDER.username,
      '--gift-recipient-name',
      HOLDER.name,
    ])();
    expect(args.premiumHolder).toBe(HOLDER.username);
    expect(args.giftRecipient).toBe(HOLDER.username);
  });

  it('error messages never echo the gift values; the usage names the options', () => {
    const messages = [
      messageOf(parse(GIFT_ARGS)),
      messageOf(parse([...CONFIRM, '--gift-recipient', GIFT.username])),
      messageOf(parse([...CONFIRM, '--gift-recipient-name', GIFT.name])),
    ];
    for (const message of messages) {
      expect(message).toContain('--gift-recipient');
      expectClean(message, giftSecretForms());
    }
    expect(FRAGMENT_RECORD_USAGE).toContain(
      '[--gift-recipient <username> --gift-recipient-name <their name>]',
    );
  });
});

describe('--gift-recipient without --confirm-no-payment, end to end', () => {
  const h = useTempFolder();

  it('exits 2 before any request and prints no gift value', async () => {
    const { code, fake, stdout, stderr } = await runRecorder(h, GIFT_ARGS);
    expect(code).toBe(2);
    expect(fake.calls).toEqual([]);
    expect(stderr[0]).toContain('--gift-recipient needs --confirm-no-payment');
    for (const line of [...stdout, ...stderr]) expectClean(line, giftSecretForms());
  });

  it('with --recipient-age-check: exits 2 before any request', async () => {
    const extra = [...CONFIRM, ...GIFT_ARGS, '--recipient-age-check'];
    const { code, fake, stderr } = await runRecorder(h, extra);
    expect(code).toBe(2);
    expect(fake.calls).toEqual([]);
    expect(stderr[0]).toContain('--recipient-age-check cannot be used with --gift-recipient');
  });
});
