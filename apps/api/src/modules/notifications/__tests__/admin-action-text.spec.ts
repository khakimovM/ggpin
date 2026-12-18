import { translate } from '../../../common/i18n/translate';
import { adminActionParams, adminActionText, adminActorText } from '../admin-action-text';

// The adminAction alert's `{action}` (S10 fix round, audit L-2): an FX_SET names the pair, the
// previous and the new rate and the move; anything else, or a row that does not fit, is the code.

const fx = (before: unknown, after: unknown) => ({ action: 'FX_SET', before, after });

describe('adminActionText', () => {
  it('FX_SET: pair, previous -> new rate and the move in bps, in both languages', () => {
    const audit = fx(
      { previous: { id: 'r0', rate: '12800', source: 'manual' } },
      { pair: 'USDT_UZS', rate: '13000' },
    );
    expect(adminActionText(audit)).toBe('FX_SET USDT_UZS: 12800 → 13000 (157 bps)');
    expect(adminActionText(audit, 'ru')).toBe('FX_SET USDT_UZS: 12800 → 13000 (157 б.п.)');
  });

  it('FX_SET without a previous rate shows dashes', () => {
    expect(adminActionText(fx({ previous: null }, { pair: 'TON_USDT', rate: '3.1' }))).toBe(
      'FX_SET TON_USDT: - → 3.1 (- bps)',
    );
  });

  const markup = (after: unknown) => ({ action: 'PRODUCT_MARKUP', before: {}, after });
  const changed = { nameUz: 'PUBG <b>', markupBps: 1050, markups: [{ id: 'a' }, { id: 'b' }] };

  it('PRODUCT_MARKUP: the product, the new percent and the packages changed, in both languages', () => {
    expect(adminActionText(markup(changed))).toBe(
      'PRODUCT_MARKUP PUBG <b>: yangi ustama 10.5%, o‘zgargan paketlar: 2 ta',
    );
    expect(adminActionText(markup(changed), 'ru')).toBe(
      'PRODUCT_MARKUP PUBG <b>: новая наценка 10.5%, изменено пакетов: 2',
    );
    // The product's name is owner-written text: the alert escapes it, once.
    const text = translate('uz', 'alerts.bankFeed.adminAction', {
      action: adminActionText(markup(changed)),
      actor: 'A',
      ref: 'audit1',
    });
    expect(text).toContain('PRODUCT_MARKUP PUBG &lt;b&gt;: yangi ustama');
  });

  it.each([
    ['no row', null],
    ['no name', { ...changed, nameUz: undefined }],
    ['a markup that is not bps', { ...changed, markupBps: '1050' }],
    ['a markup out of range', { ...changed, markupBps: 10_001 }],
    ['no packages', { ...changed, markups: [] }],
    ['packages of another shape', { ...changed, markups: 2 }],
  ])('a PRODUCT_MARKUP row that does not fit (%s) is the bare code', (_name, after) => {
    expect(adminActionText(markup(after))).toBe('PRODUCT_MARKUP');
  });

  it('FX_JUMP_LIMIT: from which percent to which; a row that does not fit is the bare code', () => {
    const limit = (from: unknown, to: unknown) => ({
      action: 'FX_JUMP_LIMIT',
      before: { maxJumpBps: from },
      after: { maxJumpBps: to },
    });
    expect(adminActionText(limit(2000, 2550))).toBe(
      'FX_JUMP_LIMIT TON/USDT: 24 soatlik sakrash chegarasi 20% → 25.5%',
    );
    expect(adminActionText(limit(2000, 1500), 'ru')).toBe(
      'FX_JUMP_LIMIT TON/USDT: предел скачка за 24 часа 20% → 15%',
    );
    expect(adminActionText(limit(2000, 9000))).toBe('FX_JUMP_LIMIT');
    expect(adminActionText(limit(undefined, 1500))).toBe('FX_JUMP_LIMIT');
  });

  it('any other action, or an FX_SET row that does not fit, is the bare code', () => {
    expect(adminActionText({ action: 'ORDER_RETRY', before: {}, after: {} })).toBe('ORDER_RETRY');
    expect(adminActionText(fx({}, { pair: 'TON_UZS', rate: '1' }))).toBe('FX_SET');
    expect(adminActionText(fx({}, { pair: 'USDT_UZS', rate: '<b>' }))).toBe('FX_SET');
    expect(adminActionText(fx(null, null))).toBe('FX_SET');
  });
});

// 9B-M3 (Q4, Q8): who acted, read from the AuditLog row; the role in words.
describe('adminActorText', () => {
  const admin = (after: unknown, actorId: string | null = 'adm1') => ({
    actorType: 'ADMIN',
    actorId,
    after,
  });

  it('an admin: name and the role the row recorded, in each language', () => {
    const row = admin({ adminRole: 'SUPPORT' });
    const found = { name: 'Night', role: 'OWNER' };
    expect(adminActorText(row, found)).toBe('Night (Yordamchi)');
    expect(adminActorText(row, found, 'ru')).toBe('Night (Поддержка)');
  });

  it.each([
    ['OWNER', 'Ega', 'Владелец'],
    ['OPERATOR', 'Operator', 'Оператор'],
    ['SUPPORT', 'Yordamchi', 'Поддержка'],
  ])('%s is named in words (uz %s, ru %s)', (role, uz, ru) => {
    expect(adminActorText(admin({}), { name: 'A', role })).toBe(`A (${uz})`);
    expect(adminActorText(admin({}), { name: 'A', role }, 'ru')).toBe(`A (${ru})`);
  });

  it('a row without adminRole falls back to the current role; a gone admin to its id', () => {
    expect(adminActorText(admin(null), { name: 'A', role: 'OPERATOR' })).toBe('A (Operator)');
    expect(adminActorText(admin({}), null)).toBe('adm1');
    expect(adminActorText(admin({ adminRole: 'OWNER' }), null)).toBe('adm1 (Ega)');
    expect(adminActorText(admin({}, null), null)).toBe('?');
    // An unknown role is shown as it is (escaped later by translate), never hidden.
    expect(adminActorText(admin({ adminRole: 'AUDITOR' }), null)).toBe('adm1 (AUDITOR)');
  });

  it('the name the row recorded wins over the current one (9B-M SA F3: renamed later)', () => {
    const found = { name: 'New', role: 'OWNER' };
    expect(adminActorText(admin({ adminRole: 'OPERATOR', adminName: 'Old' }), found)).toBe(
      'Old (Operator)',
    );
    expect(adminActorText(admin({ adminName: 'Old' }), null)).toBe('Old');
    // A blank snapshot is no name: the current one, then the id.
    expect(adminActorText(admin({ adminName: '  ' }), found)).toBe('New (Ega)');
  });

  it('the CLI is "CLI (<operator>)"; the system is its actor type', () => {
    const cli = (after: unknown) => ({ actorType: 'CLI', actorId: null, after });
    expect(adminActorText(cli({ operator: 'aziz' }), null)).toBe('CLI (aziz)');
    expect(adminActorText(cli({ operator: '  ' }), null)).toBe('CLI');
    expect(adminActorText(cli(null), null)).toBe('CLI');
    expect(adminActorText({ actorType: 'SYSTEM', actorId: null, after: {} }, null)).toBe('SYSTEM');
  });
});

describe('adminActionParams and the alert text', () => {
  const row = {
    id: 'aud9',
    action: 'WALLET_ADJUST',
    actorType: 'ADMIN',
    actorId: 'adm1',
    before: null,
    after: { adminRole: 'OWNER' },
  };
  const sources = (name = 'Aziz') => ({
    auditLog: (id: string) => Promise.resolve(id === row.id ? row : null),
    admin: () => Promise.resolve({ name, role: 'OWNER' as const }),
  });

  it.each([
    ['uz', 'Aziz (Ega)', '🛠 Admin amali: WALLET_ADJUST\nKim: Aziz (Ega)\nAudit: aud9'],
    [
      'ru',
      'Aziz (Владелец)',
      '🛠 Действие в админке: WALLET_ADJUST\nКто: Aziz (Владелец)\nАудит: aud9',
    ],
  ] as const)('%s text (the owner-approved wording, D-70)', async (locale, actor, text) => {
    const params = await adminActionParams(sources(), 'aud9', locale);
    expect(params).toEqual({ action: 'WALLET_ADJUST', actor, ref: 'aud9' });
    expect(translate(locale, 'alerts.bankFeed.adminAction', params ?? {})).toBe(text);
  });

  it('an actor name with HTML is escaped once in the text', async () => {
    const params = await adminActionParams(sources('<b>&'), 'aud9');
    expect(params?.['actor']).toBe('<b>&'.concat(' (Ega)'));
    expect(translate('uz', 'alerts.bankFeed.adminAction', params ?? {})).toBe(
      '🛠 Admin amali: WALLET_ADJUST\nKim: &lt;b&gt;&amp; (Ega)\nAudit: aud9',
    );
  });

  it('a gone row cannot be rendered; the AdminUser is read only for an ADMIN row', async () => {
    expect(await adminActionParams(sources(), 'gone')).toBeNull();
    let asked = 0;
    const cli = {
      auditLog: () => Promise.resolve({ ...row, actorType: 'CLI', actorId: null, after: {} }),
      admin: () => {
        asked += 1;
        return Promise.resolve(null);
      },
    };
    expect((await adminActionParams(cli, 'aud9'))?.['actor']).toBe('CLI');
    expect(asked).toBe(0);
  });
});
