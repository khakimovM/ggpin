import { Address } from '@ton/core';
import {
  RECORDED_PREMIUM_PAYEE,
  RECORDED_STARS_PAYEE,
  searchPremiumFound,
} from '../__fixtures__/fragment-premium-recorded';
import {
  FRAGMENT_RECORDED_PAYEES,
  FRAGMENT_RECORDED_PAYEES_RAW,
  payeeOfAnotherProduct,
  productsWithoutPayee,
  recordedPayeeProduct,
} from '../fragment-payees';
import { warnUnrecordedPayees } from '../fragment-live';
import { FragmentAdapter } from '../fragment.adapter';
import type { LatchCause } from '../fragment-latch';
import {
  FakeApi,
  HOT_WALLET,
  LINK_MIN_VALIDITY_MS,
  NOW_MS,
  ScriptedParser,
  prepareContext,
} from './fragment-adapter.fakes';
import { PREMIUM_PAYEE_RAW, STARS_PAYEE_RAW, buildRecordedAdapter } from './premium-recorded.fakes';

// D-89 SA L-3: FRAGMENT_PAY_ADDRESSES holds both products' payees (L-6 makes it mandatory on a live
// mainnet worker), so the allowlist alone would let a Stars link pay Fragment's Premium account and
// the other way round. A link of one product to the OTHER product's recorded payee is REFUSED
// PAYEE before anything is signed and closes the latch like any foreign payee: the payee is not
// in anything a customer types, so only a Fragment change or someone in the middle can cause it.

const NOT_IN_ALLOWLIST = 'the payee is not in FRAGMENT_PAY_ADDRESSES';
const OTHER_PRODUCT = 'the payee is the recorded payee of another Fragment product';

/** Every spelling a link may carry for `friendly` (review SA I-3): one account, one rule. */
function spellings(friendly: string): (readonly [string, string])[] {
  const address = Address.parse(friendly);
  return [
    ['UQ (as recorded)', friendly],
    ['EQ (bounceable)', address.toString({ bounceable: true })],
    ['kQ (bounceable, test-only flag)', address.toString({ bounceable: true, testOnly: true })],
    ['raw', address.toRawString()],
    ['raw in upper case', address.toRawString().toUpperCase()],
  ];
}

describe('the recorded payee table', () => {
  it('is the recorded fixture: two different accounts, one per product', () => {
    expect(FRAGMENT_RECORDED_PAYEES).toEqual({
      STARS: RECORDED_STARS_PAYEE,
      PREMIUM: RECORDED_PREMIUM_PAYEE,
    });
    expect(FRAGMENT_RECORDED_PAYEES_RAW).toEqual({
      STARS: STARS_PAYEE_RAW,
      PREMIUM: PREMIUM_PAYEE_RAW,
    });
    expect(STARS_PAYEE_RAW).not.toBe(PREMIUM_PAYEE_RAW);
  });

  it('names the product of a recorded payee, and only of a recorded one', () => {
    expect(recordedPayeeProduct(STARS_PAYEE_RAW)).toBe('STARS');
    expect(recordedPayeeProduct(PREMIUM_PAYEE_RAW)).toBe('PREMIUM');
    expect(recordedPayeeProduct(`0:${'cd'.repeat(32)}`)).toBeNull();
    expect(payeeOfAnotherProduct(STARS_PAYEE_RAW, 'STARS')).toBe(false);
    expect(payeeOfAnotherProduct(STARS_PAYEE_RAW, 'PREMIUM')).toBe(true);
    expect(payeeOfAnotherProduct(`0:${'cd'.repeat(32)}`, 'PREMIUM')).toBe(false);
    expect(productsWithoutPayee([STARS_PAYEE_RAW, PREMIUM_PAYEE_RAW])).toEqual([]);
    expect(productsWithoutPayee([STARS_PAYEE_RAW])).toEqual(['PREMIUM']);
    expect(productsWithoutPayee([])).toEqual(['STARS', 'PREMIUM']);
  });
});

describe('Premium on the recorded answers, both payees allowed', () => {
  it.each(spellings(RECORDED_PREMIUM_PAYEE))('the Premium payee, %s: READY', async (_, address) => {
    const built = buildRecordedAdapter();
    built.api.setLink({ address });
    await expect(built.adapter.prepare(premiumOrder())).resolves.toMatchObject({
      status: 'READY',
      prepared: { request: { ton: { toAddress: PREMIUM_PAYEE_RAW } } },
    });
    expect(built.latches).toEqual([]);
  });

  it.each(spellings(RECORDED_STARS_PAYEE))(
    'the Stars payee, %s: REFUSED PAYEE',
    async (_, address) => {
      const built = buildRecordedAdapter();
      built.api.setLink({ address });
      await expect(built.adapter.prepare(premiumOrder())).resolves.toEqual({
        status: 'REFUSED',
        reason: OTHER_PRODUCT,
        code: 'PAYEE',
      });
      expect(built.latches).toEqual(['PAYEE']);
    },
  );

  it('the Stars payee: REFUSED PAYEE (held), the latch closes, nothing more is asked', async () => {
    const built = buildRecordedAdapter();
    built.api.setLink({ address: RECORDED_STARS_PAYEE });
    await expect(built.adapter.prepare(premiumOrder())).resolves.toEqual({
      status: 'REFUSED',
      reason: OTHER_PRODUCT,
      code: 'PAYEE',
    });
    expect(built.latches).toEqual(['PAYEE']);
    await expect(built.adapter.health()).resolves.toBe('DOWN');
    const asked = built.api.methods.length;
    await expect(built.adapter.prepare(premiumOrder())).rejects.toThrow('ADAPTER_DOWN');
    expect(built.api.methods).toHaveLength(asked);
  });

  it('the allowlist is checked first and unchanged: a payee outside it is still refused', async () => {
    const built = buildRecordedAdapter([STARS_PAYEE_RAW]);
    await expect(built.adapter.prepare(premiumOrder())).resolves.toMatchObject({
      reason: NOT_IN_ALLOWLIST,
      code: 'PAYEE',
    });
    expect(built.latches).toEqual(['PAYEE']);
  });
});

describe('Stars, both payees allowed', () => {
  it.each(spellings(RECORDED_STARS_PAYEE))('the Stars payee, %s: READY', async (_, address) => {
    const built = starsAdapter(address);
    await expect(built.adapter.prepare(prepareContext())).resolves.toMatchObject({
      status: 'READY',
      prepared: { request: { ton: { toAddress: STARS_PAYEE_RAW } } },
    });
    expect(built.latches).toEqual([]);
  });

  it.each(spellings(RECORDED_PREMIUM_PAYEE))(
    'the Premium payee, %s: REFUSED PAYEE (held) and the latch closes',
    async (_, address) => {
      const built = starsAdapter(address);
      await expect(built.adapter.prepare(prepareContext())).resolves.toEqual({
        status: 'REFUSED',
        reason: OTHER_PRODUCT,
        code: 'PAYEE',
      });
      expect(built.latches).toEqual(['PAYEE']);
    },
  );

  it('the Premium payee: REFUSED PAYEE (held) and the latch closes', async () => {
    const built = starsAdapter(RECORDED_PREMIUM_PAYEE);
    await expect(built.adapter.prepare(prepareContext())).resolves.toEqual({
      status: 'REFUSED',
      reason: OTHER_PRODUCT,
      code: 'PAYEE',
    });
    expect(built.latches).toEqual(['PAYEE']);
    await expect(built.adapter.health()).resolves.toBe('DOWN');
  });
});

describe('warnUnrecordedPayees (review SA L-2): a count, never an address', () => {
  it('silent when the list holds only recorded payees', () => {
    const logger = { warn: jest.fn() };
    expect(warnUnrecordedPayees([STARS_PAYEE_RAW, PREMIUM_PAYEE_RAW], logger)).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns with the number of unrecorded entries and no address', () => {
    const logger = { warn: jest.fn<void, [string]>() };
    const others = [`0:${'cd'.repeat(32)}`, `0:${'ef'.repeat(32)}`];
    expect(warnUnrecordedPayees([STARS_PAYEE_RAW, ...others], logger)).toBe(2);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const text = logger.warn.mock.calls[0]?.[0] ?? '';
    expect(text).toContain(
      'FRAGMENT_PAY_ADDRESSES: 2 address(es) are not a recorded Fragment payee',
    );
    for (const address of [...others, 'cdcd', 'efef', STARS_PAYEE_RAW]) {
      expect(text).not.toContain(address);
    }
  });
});

/** A Premium order of 3 months for the recorded recipient (premium-recorded.fakes.ts). */
function premiumOrder() {
  return prepareContext({
    product: { id: 'cmprodprem000000000000001', slug: 'telegram-premium' },
    sku: { id: 'cmsku0000000000000000001', quantity: 3 },
    recipient: {
      fields: { username: 'synthetic_user' },
      providerRef: searchPremiumFound.found.recipient,
    },
  });
}

/** The scripted Stars adapter with BOTH recorded payees allowed and the link paying `address`. */
function starsAdapter(address: string) {
  const parser = new ScriptedParser();
  const [message] = parser.linkAnswer.kind === 'OK' ? parser.linkAnswer.messages : [];
  if (message === undefined || parser.linkAnswer.kind !== 'OK') throw new Error('scripted link');
  parser.linkAnswer = { ...parser.linkAnswer, messages: [{ ...message, address }] };
  const latches: LatchCause[] = [];
  const adapter = new FragmentAdapter({
    client: new FakeApi(),
    parser,
    sessionHealth: () => Promise.resolve('OK'),
    payAddresses: new Set([STARS_PAYEE_RAW, PREMIUM_PAYEE_RAW]),
    linkMinValidityMs: LINK_MIN_VALIDITY_MS,
    hotWalletRaw: HOT_WALLET,
    now: () => NOW_MS,
    onLatch: (cause) => latches.push(cause),
  });
  return { adapter, latches };
}
