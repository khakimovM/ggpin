import { AlertSourceMissingError } from '../owner-alert.renderer';
import { renderer } from './owner-alert.test-renderer';

// OwnerAlertRenderer: the nightly reconcile alerts (split from owner-alert.renderer.spec.ts, 9B-M CR #8).

describe('reconcileOk / reconcileMismatch (the latest audit row of the day, docs/05 §10)', () => {
  const run = (after: unknown) => renderer({ reconcileRun: () => Promise.resolve({ after }) });
  const clean = {
    count: 12,
    debits: 3,
    openReviews: 1,
    historyScan: 'ok',
    mismatches: { recovered: 0, chainBreak: 0 },
  };

  it('reconcileOk: counts and the history state, nothing else', async () => {
    await expect(run(clean).render('reconcileOk', '20300504')).resolves.toBe(
      '✅ Kunlik solishtirishda farq yo‘q. Tekshirilgan xabarlar: 12. Chiqimlar: 3. ' +
        'Ochiq ko‘rib chiqishlar: 1. Tarix qayta skani: bajarildi.',
    );
  });

  it('reconcileMismatch: the non-zero codes in their fixed order, and an unread history', async () => {
    const after = {
      ...clean,
      count: 3,
      historyScan: 'unavailable',
      mismatches: { lateOverLimit: 1, recovered: 2, chainBreak: 0 },
    };
    const text = await run(after).render('reconcileMismatch', '20300504');
    expect(text).toContain('Farqlar soni: 3 (recovered=2, lateOverLimit=1)');
    expect(text).toContain(
      'bajarilmadi, bank xabarlari mijozi yoki bot id sozlanmagan yoki bu worker hozir lider emas',
    );
    const none = await run({ ...clean, historyScan: 'failed' }).render('reconcileMismatch', 'd');
    expect(none).toContain('Farqlar soni: 12 (-)');
    expect(none).toContain('xato bilan tugadi');
  });

  it('L-1 / I-1 / m1: source reasons and an old open review in the details; unknown code is ?', async () => {
    const history = {
      HUMO_BOT: { state: 'failed', reason: 'FOREIGN_CHAT' },
      UZCARD_BOT: { state: 'failed', reason: 'x; DROP' }, // a newer worker: still sent
    };
    const after = {
      ...clean,
      historyScan: 'failed',
      history,
      mismatches: { reviewOpenOver24h: 1 },
    };
    const text = await run(after).render('reconcileMismatch', '20300504');
    expect(text).toContain('(reviewOpenOver24h=1, HUMO_BOT=FOREIGN_CHAT, UZCARD_BOT=?)');
    expect(text).not.toContain('DROP');
  });

  it.each([
    ['no row', null],
    ['a fractional count', { ...clean, count: 1.5 }],
    ['an unknown history state', { ...clean, historyScan: 'maybe' }],
    ['a non-numeric mismatch', { ...clean, mismatches: { recovered: '1; DROP' } }],
    ['no mismatches object', { ...clean, mismatches: undefined }],
  ])('%s is AlertSourceMissingError (never a half-filled text)', async (_name, after) => {
    const r = after === null ? renderer({}) : run(after);
    await expect(r.render('reconcileOk', '20300504')).rejects.toBeInstanceOf(
      AlertSourceMissingError,
    );
  });

  it('reconcileFailed names the day and reads nothing from the database', async () => {
    const reconcileRun = jest.fn(() => Promise.resolve(null));
    const r = renderer({ reconcileRun });
    await expect(r.render('reconcileFailed', '20300504')).resolves.toBe(
      '⛔ 20300504 kungi solishtirish barcha urinishlarda xato bilan tugadi: farqlar ' +
        'tekshirilmadi. Worker loglarini ko‘ring; ertangi solishtirish yana oxirgi 48 soatni ' +
        'qamraydi.',
    );
    expect(reconcileRun).not.toHaveBeenCalled();
    await expect(r.render('reconcileFailed', '2030-05-04')).rejects.toBeInstanceOf(
      AlertSourceMissingError,
    );
  });
});
