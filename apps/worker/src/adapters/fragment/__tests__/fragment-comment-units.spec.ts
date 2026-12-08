import {
  HOT_WALLET,
  LINK_VALID_UNTIL,
  PAYEE,
  REQ_ID,
  buildAdapter,
  commentBoc,
  premiumContext,
  prepareContext,
  type Built,
} from './fragment-adapter.fakes';

// CR #1 / SA M-1: a comment of a known outer form whose count we cannot read (the ORDER's wording:
// "1 000" with a no-break space, "1.000", "for 1 year") holds only that order — REFUSED UNITS, the
// note PROVIDER_REFUSED_UNITS, HELD + `held` alert — and never closes the latch, so no customer's
// order can switch the adapter off for everyone. A comment we do not know at all still latches.

const UNREADABLE = {
  status: 'REFUSED',
  reason: 'the payment comment names a count we cannot read',
  code: 'UNITS',
} as const;

function setPayload(built: Built, text: string): void {
  built.parser.linkAnswer = {
    kind: 'OK',
    validUntilSec: LINK_VALID_UNTIL,
    messages: [{ address: PAYEE, amountNano: 250_000_000n, payloadBoc: commentBoc(text) }],
    from: HOT_WALLET,
    confirmId: REQ_ID,
  };
}

describe('an unreadable count holds this order only (no latch)', () => {
  it.each([
    ['1 000 with a no-break space', '1 000'],
    ['1 000 with a narrow no-break space', '1 000'],
    ['1.000', '1.000'],
  ])('Stars, %s: REFUSED UNITS, adapter stays UP', async (_, count) => {
    const built = buildAdapter();
    setPayload(built, `${count} Telegram Stars \n\nRef#FragRef01`);
    const order = prepareContext({ sku: { id: null, quantity: 1_000 } });
    for (let n = 0; n < 5; n += 1) {
      await expect(built.adapter.prepare(order)).resolves.toEqual(UNREADABLE);
    }
    expect(built.latches).toEqual([]);
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it('Premium "for 1 year": REFUSED UNITS, adapter stays UP', async () => {
    const built = buildAdapter();
    setPayload(built, 'Telegram Premium for 1 year \n\nRef#FragRef01');
    await expect(built.adapter.prepare(premiumContext(12))).resolves.toEqual(UNREADABLE);
    expect(built.latches).toEqual([]);
    await expect(built.adapter.health()).resolves.toBe('OK');
  });

  it('a readable count that differs still refuses UNITS (fail-closed, unchanged)', async () => {
    const built = buildAdapter();
    setPayload(built, '1,000 Telegram Stars \n\nRef#FragRef01');
    await expect(
      built.adapter.prepare(prepareContext({ sku: { id: null, quantity: 999 } })),
    ).resolves.toMatchObject({ status: 'REFUSED', code: 'UNITS' });
    expect(built.latches).toEqual([]);
  });

  it('a guessed grouping that names the order count is READY', async () => {
    const built = buildAdapter();
    setPayload(built, '1,000 Telegram Stars \n\nRef#FragRef01');
    await expect(
      built.adapter.prepare(prepareContext({ sku: { id: null, quantity: 1_000 } })),
    ).resolves.toMatchObject({ status: 'READY' });
  });

  it.each([
    ['another product (Premium wording on Stars)', 'Telegram Premium for 3 months \n\nRef#Frag01'],
    ['no Ref', '50 Telegram Stars'],
    ['two Refs', '50 Telegram Stars \n\nRef#Frag01 Ref#Frag02'],
    ['an unsafe Ref', '50 Telegram Stars \n\nRef#Frag.01'],
  ])('%s: still SHAPE (latched)', async (_, text) => {
    const built = buildAdapter();
    setPayload(built, text);
    await expect(built.adapter.prepare(prepareContext())).rejects.toThrow('ADAPTER_DOWN');
    expect(built.latches).toEqual(['SHAPE']);
  });
});
