import { translate } from '../../../common/i18n/translate';
import { adminActionText } from '../admin-action-text';

// 9B-M CR #6: the FX_SET detail is the `{action}` param of alerts.adminAction, so it must reach the
// alert unescaped and be escaped exactly once there. The real pair and rates are schema-checked
// and cannot hold `&` or `<`, so this test lets the pair schema accept any text (and fixes the
// bps): a detail param escaped before the alert would show up as `&amp;amp;`.

jest.mock('@repo/shared', () => {
  const actual: Record<string, unknown> = jest.requireActual('@repo/shared');
  return {
    ...actual,
    ManualFxPairSchema: {
      safeParse: (value: unknown) => ({ success: typeof value === 'string', data: value }),
    },
    fxRateMoveBps: () => 157n,
  };
});

const audit = {
  action: 'FX_SET',
  before: { previous: { id: 'r0', rate: '12800', source: 'manual' } },
  after: { pair: 'A&B<C>', rate: '13000' },
};

describe('FX_SET detail escaping (CR #6)', () => {
  it('the detail itself is plain text (no escaping before the alert)', () => {
    expect(adminActionText(audit)).toBe('FX_SET A&B<C>: 12800 → 13000 (157 bps)');
  });

  it('the alert escapes it exactly once', () => {
    const text = translate('uz', 'alerts.bankFeed.adminAction', {
      action: adminActionText(audit),
      actor: 'A & <B>',
      ref: 'audit1',
    });
    expect(text).toContain('FX_SET A&amp;B&lt;C&gt;: 12800 → 13000 (157 bps)');
    expect(text).toContain('A &amp; &lt;B&gt;');
    expect(text).not.toContain('&amp;amp;');
    expect(text).not.toContain('&amp;lt;');
  });
});
