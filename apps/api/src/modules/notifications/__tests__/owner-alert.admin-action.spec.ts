import { AlertSourceMissingError } from '../owner-alert.renderer';
import { renderer } from './owner-alert.test-renderer';

// OwnerAlertRenderer: the adminAction alert (split from owner-alert.renderer.spec.ts, 9B-M CR #8).

describe('adminAction (re-review N2 FX_SET detail; 9B-M3 "Kim" line from the audit row)', () => {
  const cli =
    (action: string, extra: Record<string, unknown> = {}) =>
    () =>
      Promise.resolve({
        id: 'aud2',
        action,
        actorType: 'CLI',
        actorId: null,
        before: {},
        after: { operator: 'aziz', ...extra },
      });

  it('an FX_SET audit row names the pair, both rates and the move', async () => {
    const auditLog = () =>
      Promise.resolve({
        id: 'aud1',
        action: 'FX_SET',
        actorType: 'CLI',
        actorId: null,
        before: { previous: { id: 'fx0', rate: '12800' } },
        after: { pair: 'USDT_UZS', rate: '13000', operator: 'aziz' },
      });
    await expect(renderer({ auditLog }).render('adminAction', 'aud1')).resolves.toBe(
      '🛠 Admin amali: FX_SET USDT_UZS: 12800 → 13000 (157 bps)\nKim: CLI (aziz)\nAudit: aud1',
    );
  });

  it('any other action keeps the bare code; a missing row cannot be rendered', async () => {
    await expect(
      renderer({ auditLog: cli('ORDER_RETRY') }).render('adminAction', 'aud2'),
    ).resolves.toBe('🛠 Admin amali: ORDER_RETRY\nKim: CLI (aziz)\nAudit: aud2');
    await expect(renderer({}).render('adminAction', 'gone')).rejects.toBeInstanceOf(
      AlertSourceMissingError,
    );
  });

  it('an admin: the name from AdminUser, the role the row recorded, in words', async () => {
    const asked: string[] = [];
    const r = renderer({
      auditLog: () =>
        Promise.resolve({
          id: 'aud3',
          action: 'WALLET_ADJUST',
          actorType: 'ADMIN',
          actorId: 'adm1',
          before: null,
          after: { adminRole: 'OPERATOR' },
        }),
      admin: (id) => {
        asked.push(id);
        return Promise.resolve({ name: 'Shift two', role: 'SUPPORT' });
      },
    });
    await expect(r.render('adminAction', 'aud3')).resolves.toBe(
      '🛠 Admin amali: WALLET_ADJUST\nKim: Shift two (Operator)\nAudit: aud3',
    );
    expect(asked).toEqual(['adm1']);
  });

  it('HTML-escapes the admin name and the CLI operator exactly once', async () => {
    const admin = renderer({
      auditLog: () =>
        Promise.resolve({
          id: 'aud4',
          action: 'ORDER_REFUND',
          actorType: 'ADMIN',
          actorId: 'adm1',
          before: null,
          after: {},
        }),
      admin: () => Promise.resolve({ name: '<b>&', role: 'OWNER' }),
    });
    await expect(admin.render('adminAction', 'aud4')).resolves.toBe(
      '🛠 Admin amali: ORDER_REFUND\nKim: &lt;b&gt;&amp; (Ega)\nAudit: aud4',
    );
    const op = renderer({ auditLog: cli('CARD_RESUME', { operator: '<b>&' }) });
    await expect(op.render('adminAction', 'aud2')).resolves.toBe(
      '🛠 Admin amali: CARD_RESUME\nKim: CLI (&lt;b&gt;&amp;)\nAudit: aud2',
    );
  });
});
