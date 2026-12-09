import { readdirSync } from 'node:fs';
import path from 'node:path';
import { Address, beginCell } from '@ton/core';
import {
  FRAGMENT_PAY_ADDRESS,
  OWNER_WALLET_RAW,
} from '../../adapters/fragment/__tests__/fragment-fakes';
import { GIFT } from '../../adapters/fragment/__tests__/gift-fakes';
import { parseFragmentRecordArgs } from '../fragment-record-args';
import { refFacts, singleRefOf } from '../fragment-record-ref';
import type { FakeCall, Override } from './fake-fragment';
import { CONFIRM, expectClean, runRecorder, useTempFolder } from './record-harness';

// Format 7 (delta CR, SA L-7): what the summary says about a link payload's Ref without showing it
// or any hash of it — its length, character classes and the adapter's own reading of the comment —
// and --ref-repeat-check, which compares two Refs of one run in memory and writes booleans only.

const GIFT_ARGS = ['--gift-recipient', GIFT.username, '--gift-recipient-name', GIFT.name];

describe('refFacts', () => {
  it('a recorded-form Stars comment: length, classes and the adapter reading, no hash', () => {
    expect(refFacts('1000 Telegram Stars \n\nRef#Fr4g_Ref-9')).toEqual({
      refLength: 10,
      refCharset: { case: 'mixed', underscore: true, hyphen: true },
      commentParse: { product: 'STARS', units: 1_000, refShapeOk: true },
    });
  });

  it('the character classes', () => {
    const caseOf = (ref: string) => refFacts(`50 Telegram Stars \n\nRef#${ref}`)?.refCharset.case;
    expect(caseOf('abcd1')).toBe('lower');
    expect(caseOf('ABCD1')).toBe('upper');
    expect(caseOf('aBcD')).toBe('mixed');
    expect(caseOf('123456789')).toBe('digits');
  });

  it('a Premium comment, an unreadable count, an unknown wording', () => {
    // Record 3 (2026-12-09): the tool printed units null for "1 year"; it reads the shared rule.
    expect(refFacts('Telegram Premium for 1 year \n\nRef#PremRef01')?.commentParse).toEqual({
      product: 'PREMIUM',
      units: 12,
      refShapeOk: true,
    });
    expect(refFacts('Telegram Premium for 12 months \n\nRef#PremRef01')?.commentParse).toEqual({
      product: 'PREMIUM',
      units: null,
      refShapeOk: true,
    });
    expect(refFacts('1.000 Telegram Stars \n\nRef#Abcd1')?.commentParse).toEqual({
      product: 'STARS',
      units: null,
      refShapeOk: true,
    });
    expect(refFacts('50 Telegram Stars for @someone\n\nRef#Abcd1')?.commentParse).toEqual({
      product: null,
      units: null,
      refShapeOk: true,
    });
  });

  it('a Ref the adapter would refuse: refShapeOk false', () => {
    expect(refFacts('50 Telegram Stars \n\nRef#abc')?.commentParse.refShapeOk).toBe(false);
    expect(refFacts('50 Telegram Stars \n\nRef#Abcd1 Ref#Efgh2')?.commentParse).toEqual({
      product: null,
      units: null,
      refShapeOk: false,
    });
  });

  it('refShapeOk counts Ref# marks as the adapter does (a malformed second mark too)', () => {
    expect(refFacts('50 Telegram Stars \n\nRef#Abcd1 Ref#!')?.commentParse.refShapeOk).toBe(false);
    expect(singleRefOf('50 Telegram Stars \n\nRef#Abcd1 Ref#!')).toBeNull();
  });

  it('no comment or no Ref: null; singleRefOf only for exactly one Ref', () => {
    expect(refFacts(null)).toBeNull();
    expect(refFacts('50 Telegram Stars')).toBeNull();
    expect(refFacts('Ref#')).toBeNull();
    expect(singleRefOf('50 Telegram Stars \n\nRef#Abcd1')).toBe('Abcd1');
    expect(singleRefOf('Ref#Abcd1 Ref#Efgh2')).toBeNull();
    expect(singleRefOf(null)).toBeNull();
  });
});

describe('--ref-repeat-check arguments', () => {
  const CTX = { home: path.resolve('/home/x'), cwd: path.resolve('/home/x'), now: new Date(0) };
  const BASE = ['--cookies', 'c.txt', '--username', 'owner_one', '--telegram-id', '700100200'];
  const parse = (extra: string[]) => () => parseFragmentRecordArgs([...BASE, ...extra], CTX);

  it('only with --gift-recipient; absent unless given', () => {
    expect(parse([...CONFIRM, ...GIFT_ARGS, '--ref-repeat-check'])().refRepeatCheck).toBe(true);
    expect(parse([...CONFIRM, ...GIFT_ARGS])()).not.toHaveProperty('refRepeatCheck');
    expect(parse([...CONFIRM, '--ref-repeat-check'])).toThrow(
      '--ref-repeat-check needs --gift-recipient',
    );
  });
});

describe('summary: Ref facts and --ref-repeat-check, never a Ref', () => {
  const h = useTempFolder();
  const REFS = ['Fr4g_Ref-9', 'Fr4g_Ref-8'];
  /** A second sending wallet, not --wallet: what the repeated link names must be redacted too. */
  const OTHER_FROM = `0:${'cd'.repeat(32)}`;
  const otherFromForms = () => {
    const address = Address.parse(OTHER_FROM);
    return [
      OTHER_FROM,
      address.toString({ bounceable: true }),
      address.toString({ bounceable: false }),
    ];
  };
  const payloadOf = (text: string) =>
    beginCell().storeUint(0, 32).storeStringTail(text).endCell().toBoc().toString('base64');
  const starsComment = (ref: string) => `1000 Telegram Stars \n\nRef#${ref}`;
  const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), {
      headers: { 'content-type': 'application/json' },
    });
  interface LinkPlan {
    readonly comment: string;
    readonly from?: string;
  }
  /** Answers each gift Stars link with the next plan; the confirm id echoes the call's id. */
  const starsLinks = (plans: readonly LinkPlan[]): Override => {
    let n = 0;
    return (call: FakeCall) => {
      if (call.form?.get('method') !== 'getBuyStarsLink') return null;
      const plan = plans[Math.min(n, plans.length - 1)] ?? { comment: '' };
      n += 1;
      return json({
        ok: true,
        transaction: {
          validUntil: 1_900_000_000,
          from: plan.from ?? OWNER_WALLET_RAW,
          messages: [
            {
              address: FRAGMENT_PAY_ADDRESS,
              amount: '15400000000',
              payload: payloadOf(plan.comment),
            },
          ],
        },
        confirm_method: 'confirmReq',
        confirm_params: { id: call.form.get('id') ?? '' },
      });
    };
  };
  /** The second gift Stars init answers without a req_id; everything else as `links`. */
  const repeatInitWithoutReqId = (links: Override): Override => {
    let inits = 0;
    return (call: FakeCall) => {
      if (call.form?.get('method') !== 'initBuyStarsRequest') return links(call);
      inits += 1;
      return inits === 2 ? json({ myself: false, amount: '15.4' }) : null;
    };
  };
  const summary = () =>
    JSON.parse(h.staged('summary.json')) as Record<string, unknown> & {
      linkPayloads: { starsGift: unknown[] };
    };
  const expectNoRefStaged = () => {
    for (const file of readdirSync(h.stagingDir())) {
      for (const ref of REFS) expect(h.staged(file)).not.toContain(ref);
    }
  };
  const REPEAT = [...CONFIRM, ...GIFT_ARGS, '--gift-stars', '1000', '--ref-repeat-check'];
  const methodsOf = (calls: readonly FakeCall[]) =>
    calls.map((c) => c.form?.get('method')).filter((m) => m !== undefined);

  it('the gift Stars link: template, length, classes and reading; the Ref nowhere', async () => {
    await runRecorder(h, [...CONFIRM, ...GIFT_ARGS, '--gift-stars', '1000'], {
      override: starsLinks([{ comment: starsComment(REFS[0] ?? '') }]),
    });
    expect(summary().linkPayloads.starsGift).toEqual([
      expect.objectContaining({
        comment: '1000 Telegram Stars <U+000A><U+000A>Ref#<OTHER_REF>',
        ref: {
          refLength: 10,
          refCharset: { case: 'mixed', underscore: true, hyphen: true },
          commentParse: { product: 'STARS', units: 1_000, refShapeOk: true },
        },
      }),
    ]);
    expect(summary()).not.toHaveProperty('refRepeat');
    expectNoRefStaged();
  });

  it.each([
    ['a new Ref per init', REFS[1] ?? '', { sameRef: false, sameRefKey: false }],
    ['the same Ref twice', REFS[0] ?? '', { sameRef: true, sameRefKey: true }],
    [
      'the same Ref in another case',
      (REFS[0] ?? '').toUpperCase(),
      { sameRef: false, sameRefKey: true },
    ],
  ])('--ref-repeat-check, %s: booleans only', async (_, second, same) => {
    const plans = [
      { comment: starsComment(REFS[0] ?? '') },
      { comment: starsComment(second), from: OTHER_FROM },
    ];
    const { code, fake, stdout, stderr } = await runRecorder(h, REPEAT, {
      override: starsLinks(plans),
    });
    // SA L-1: a gift run's init answers are always strict text, so it ends with exit 1 by design
    // (fragment-record-gift.spec.ts); the only withheld lines are those strict values.
    expect(code).toBe(1);
    expect(stdout.filter((l) => l.includes('withheld:'))).toEqual(
      stdout.filter((l) =>
        /withheld: init-.*gift.*\.json values \(\d+ not plain text; strict\)/.test(l),
      ),
    );
    const methods = methodsOf(fake.calls);
    expect(methods.filter((m) => m === 'initBuyStarsRequest')).toHaveLength(2);
    expect(methods.filter((m) => m === 'getBuyStarsLink')).toHaveLength(2);
    // The fake's init answers one req_id for both: sameReqId reports it, it is never guessed.
    expect(summary()['refRepeat']).toEqual({ ...same, sameReqId: true });
    // Both repeat steps were really written: raw and staged.
    const raw = readdirSync(h.rawDir());
    expect(raw.some((f) => f.endsWith('-init-buy-stars-gift-repeat.json'))).toBe(true);
    expect(raw.some((f) => f.endsWith('-get-buy-stars-gift-link-repeat.json'))).toBe(true);
    const staged = readdirSync(h.stagingDir());
    expect(staged).toEqual(
      expect.arrayContaining([
        'init-buy-stars-gift-repeat.json',
        'get-buy-stars-gift-link-repeat.json',
      ]),
    );
    // The repeated link's own sending wallet (not --wallet) is redacted in every staged file.
    for (const file of staged) expectClean(h.staged(file), otherFromForms());
    for (const line of [...stdout, ...stderr]) expectClean(line, otherFromForms());
    expectNoRefStaged();
  });

  it('the repeated init without a req_id: the repeated link is skipped, no refRepeat', async () => {
    const links = starsLinks([{ comment: starsComment(REFS[0] ?? '') }]);
    const { fake, stdout } = await runRecorder(h, REPEAT, {
      override: repeatInitWithoutReqId(links),
    });
    expect(methodsOf(fake.calls).filter((m) => m === 'getBuyStarsLink')).toHaveLength(1);
    expect(summary()['skipped']).toEqual(
      expect.arrayContaining(['get-buy-stars-gift-link-repeat']),
    );
    expect(stdout.join('\n')).toContain(
      'get-buy-stars-gift-link-repeat skipped: no req_id in the repeated gift init',
    );
    expect(summary()).not.toHaveProperty('refRepeat');
  });

  it('the repeated link with two Refs: not answered, no refRepeat', async () => {
    const plans = [
      { comment: starsComment(REFS[0] ?? '') },
      { comment: `${starsComment(REFS[1] ?? '')} Ref#${REFS[0] ?? ''}` },
    ];
    const { stdout } = await runRecorder(h, REPEAT, {
      override: starsLinks(plans),
    });
    expect(stdout.join('\n')).toContain('ref repeat check: not answered');
    expect(summary()).not.toHaveProperty('refRepeat');
    expectNoRefStaged();
  });
});
