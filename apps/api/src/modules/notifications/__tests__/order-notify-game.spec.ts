import { tgOutboxJobSchema } from '@repo/shared';
import { norm, orderRenderer, orderRow } from './order-notify.test-fixtures';

// D-107: a game order's messages name the pack, the player and the id (with the zone when the game
// has one), in the customer's language. Telegram texts are the other snapshots of this folder.
const PUBG = {
  product: { nameUz: 'PUBG Mobile', nameRu: 'PUBG Mobile' },
  sku: { labelUz: '60 UC', labelRu: '60 UC' },
  recipient: { playerId: '0051234567', displayName: 'SardorPRO' },
} as const;
const MLBB = {
  product: { nameUz: 'Mobile Legends', nameRu: 'Mobile Legends' },
  sku: { labelUz: '86 olmos', labelRu: '86 алмазов' },
  recipient: { playerId: '84512376', zone: '0231', displayName: 'Layla' },
} as const;

const KINDS = {
  ORDER_ACCEPTED: { status: 'PAID' },
  ORDER_DELIVERED: { status: 'DELIVERED', deliveredAt: new Date('2030-01-01T09:00:00Z') },
  ORDER_REVIEW: { status: 'HELD', statusReason: 'LOW_BALANCE' },
} as const;

async function textOf(
  kind: keyof typeof KINDS,
  locale: 'uz' | 'ru',
  over: Parameters<typeof orderRow>[0],
): Promise<string> {
  const row = orderRow({
    quantity: 1,
    user: { ...orderRow().user, locale },
    ...KINDS[kind],
    ...over,
  });
  const result = await orderRenderer({ order: () => Promise.resolve(row) }).render(kind, row.id);
  if (result.kind !== 'message') throw new Error(`expected a message, got ${result.kind}`);
  return norm(tgOutboxJobSchema.parse(result.job)).text;
}

describe('game order messages (D-107)', () => {
  const cases = (['ORDER_ACCEPTED', 'ORDER_DELIVERED'] as const).flatMap((kind) =>
    (['uz', 'ru'] as const).map((locale) => [kind, locale] as const),
  );

  it.each(cases)('%s in %s: pack, name, id and zone', async (kind, locale) => {
    expect(await textOf(kind, locale, PUBG)).toMatchSnapshot('id');
    expect(await textOf(kind, locale, MLBB)).toMatchSnapshot('id and zone');
  });

  it('the supplier gave no name of its own: the id is printed once', async () => {
    const id = { playerId: '84512376', displayName: '84512376' };
    expect(await textOf('ORDER_ACCEPTED', 'uz', { ...MLBB, recipient: id })).toMatch(
      /→ ID <code>84512376<\/code>$/,
    );
    expect(
      await textOf('ORDER_ACCEPTED', 'uz', { ...MLBB, recipient: { ...id, zone: '0231' } }),
    ).toMatch(/→ ID <code>84512376<\/code>, Zone ID <code>0231<\/code>$/);
  });

  it.each(['uz', 'ru'] as const)('every stored value is escaped (%s)', async (locale) => {
    const text = await textOf('ORDER_DELIVERED', locale, {
      ...MLBB,
      sku: { labelUz: '<i>86</i>', labelRu: '<i>86</i>' },
      recipient: {
        displayName: '</code><a href="https://evil.test">x</a>',
        playerId: '1<b>2</b>',
        zone: '3&4</code>',
      },
    });
    expect(text).toContain('(&lt;i&gt;86&lt;/i&gt;)');
    expect(text).toContain(
      '<code>&lt;/code&gt;&lt;a href="https://evil.test"&gt;x&lt;/a&gt;</code>',
    );
    expect(text).toContain('<code>1&lt;b&gt;2&lt;/b&gt;</code>');
    expect(text).toContain('<code>3&amp;4&lt;/code&gt;</code>');
    expect(text).not.toMatch(/<(a|b|i)[ >]/);
    expect(text.split('</code>')).toHaveLength(4);
  });

  it.each([
    ['uz', '⏳ #1042 tekshirilmoqda. Tez orada xabar beramiz. Pul xavfsiz.'],
    ['ru', '⏳ Заказ #1042 на проверке. Скоро сообщим результат. Деньги в безопасности.'],
  ] as const)(
    'under review (%s): no "within 15 minutes", the supplier sets the time',
    async (locale, text) => {
      expect(await textOf('ORDER_REVIEW', locale, PUBG)).toBe(text);
      expect(await textOf('ORDER_REVIEW', locale, MLBB)).toBe(text);
    },
  );
});
