// «Amaldagi kurslar» with the guard's figures, and «Chegarani o‘zgartirish»: raising takes a code,
// lowering warns when today's rate would not pass. The API is faked.
import type { AdminFxGuardPair, AdminFxGuardResponse, AdminFxRate } from '@repo/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestConfirmation } from '../../../lib/api/confirmations';
import { ApiError } from '../../../lib/api/errors';
import { getFxGuard, listFxHistory } from '../../../lib/api/reads';
import { setFxJumpLimit } from '../../../lib/api/writes-fx';
import { asOwner, typeCode } from '../../admins/__tests__/admins-kit';
import { CurrentRates } from '../CurrentRates';
import { limitRefusesCurrent, plainRate, typedLimit } from '../fx-guard-model';

vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  listFxHistory: vi.fn(),
  getFxGuard: vi.fn(),
}));
vi.mock('../../../lib/api/writes-fx', () => ({ setFxRate: vi.fn(), setFxJumpLimit: vi.fn() }));
vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const REASON = 'TON bozorda tinch, chegarani o‘zgartiramiz';
const OPEN = 'Chegarani o‘zgartirish';
const TITLE = 'TON kursining sakrash chegarasi';
const SETTINGS = [
  { key: 'FX_MAX_AGE_MS', value: '1800000', unit: 'MS', source: 'constant' },
  { key: 'FX_MAX_JUMP_BPS', value: '1000', unit: 'BPS', source: 'constant' },
] as const;

const rate = (pair: AdminFxRate['pair'], value: string): AdminFxRate => ({
  id: `mk${pair}`,
  pair,
  rate: value,
  source: 'live:x',
  createdAt: new Date(Date.now() - 65_000).toISOString(),
});
const TON: AdminFxGuardPair = {
  pair: 'TON_USDT',
  current: rate('TON_USDT', '3.60000000'),
  anchors: { low: '3.2', high: '3.60000000', ownerAt: null },
  maxJumpBps: 2000,
  downsideBps: null,
  accepts: { low: '2.88', high: '3.84' },
};
const USDT: AdminFxGuardPair = {
  pair: 'USDT_UZS',
  current: rate('USDT_UZS', '12650'),
  anchors: { low: '12600', high: '12650', ownerAt: new Date().toISOString() },
  maxJumpBps: 1000,
  downsideBps: 300,
  accepts: { low: '12270.5', high: '13860' },
};
const LIMIT = { maxJumpBps: 2000, defaultBps: 2000, minBps: 500, maxBps: 3000, setAt: null };
const guard = (over: Partial<AdminFxGuardPair> = {}): AdminFxGuardResponse => ({
  at: new Date().toISOString(),
  jumpLimit: LIMIT,
  pairs: [USDT, { ...TON, ...over }],
});
const refusal = (path: string, code: string) =>
  new ApiError({
    status: 400,
    code: 'VALIDATION_ERROR',
    fromServer: true,
    details: { fields: [{ path, code }] },
  });

beforeEach(() => {
  window.sessionStorage.clear();
  vi.mocked(listFxHistory).mockImplementation((query) =>
    Promise.resolve({
      items: [rate(query.pair as AdminFxRate['pair'], '2')],
      meta: { page: 1, limit: 1, total: 1 },
    }),
  );
  vi.mocked(getFxGuard).mockReset().mockResolvedValue(guard());
  vi.mocked(setFxJumpLimit)
    .mockReset()
    .mockResolvedValue({ maxJumpBps: 2500, previousBps: 2000, auditId: 'a1', applied: true });
  vi.mocked(requestConfirmation)
    .mockReset()
    .mockResolvedValue({ challengeId: 'ch_fx', expiresInSec: 180 });
});

const card = async (pair: string) => {
  const name = await screen.findByText(pair);
  const item = name.closest('li');
  if (item === null) throw new Error(`no card ${pair}`);
  return item;
};

describe('the guard figures under the rates', () => {
  it('the window, the limit and what is accepted; the dollar also how far it may fall', async () => {
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    const ton = await card('TON/USDT');
    await waitFor(() => expect(ton).toHaveTextContent('24 soatda3.2 – 3.6'));
    expect(ton).toHaveTextContent('Sakrash chegarasi20%');
    expect(ton).toHaveTextContent('Qabul qilinadi2.88 – 3.84');
    const usdt = await card('USDT/UZS');
    expect(usdt).toHaveTextContent('Ega tasdiqlaganidan beri12600 – 12650');
    expect(usdt).toHaveTextContent('Sakrash chegarasi10%, pasayish 3%');
    expect(await card('TON/UZS')).not.toHaveTextContent('Sakrash');
  });

  it('nothing to compare with, or no rate that fits: what that means is said', async () => {
    vi.mocked(getFxGuard).mockResolvedValueOnce(guard({ anchors: null, accepts: null }));
    const { unmount } = asOwner(<CurrentRates settings={[...SETTINGS]} />);
    expect(await screen.findByText(/solishtiradigan kurs yo‘q/)).toBeInTheDocument();
    unmount();
    vi.mocked(getFxGuard).mockResolvedValueOnce(guard({ accepts: null }));
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    expect(await screen.findByText(/orasi chegaradan katta/)).toBeInTheDocument();
  });

  it('a failed guard read keeps the rates and hides the dialog button', async () => {
    vi.mocked(getFxGuard).mockRejectedValue(
      new ApiError({ status: 404, code: 'NOT_FOUND', fromServer: true }),
    );
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    expect(await screen.findAllByText('Chegara maʼlumoti o‘qilmadi')).toHaveLength(2);
    expect(screen.getAllByText('2')).toHaveLength(3);
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
  });

  it('without fx.jumpLimit the figures are there, the button is not', async () => {
    asOwner(<CurrentRates settings={[...SETTINGS]} />, ['fx.jumpLimit']);
    expect(await screen.findByText('2.88 – 3.84')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: OPEN })).toBeNull();
  });
});

describe('the limit dialog', { timeout: 30_000 }, () => {
  async function openDialog() {
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    fireEvent.click(await screen.findByRole('button', { name: OPEN }));
    const box = within(screen.getByRole('dialog', { name: TITLE }));
    const type = (name: RegExp, value: string) =>
      fireEvent.change(box.getByRole('textbox', { name }), { target: { value } });
    type(/Sabab/, REASON);
    return { box, type, submit: () => box.getByRole('button', { name: 'Saqlash' }) };
  }

  it('raising: the code first, bound to the new limit, then one write', async () => {
    const user = userEvent.setup();
    const { box, type, submit } = await openDialog();
    type(/Yangi chegara/, '25');
    expect(box.getByText(/xato kurs ham o‘tib ketishi/)).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith({ action: 'fx.jumpLimit', maxJumpBps: 2500 });
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(vi.mocked(setFxJumpLimit).mock.calls[0]?.[0]).toEqual({
      maxJumpBps: 2500,
      reason: REASON,
      otp: { challengeId: 'ch_fx', code: '123456' },
    });
    expect(await screen.findByText('Chegara: 20% → 25%')).toBeInTheDocument();
  });

  it('lowering: no code; a warning only when today’s rate would not pass', async () => {
    const { box, type, submit } = await openDialog();
    type(/Yangi chegara/, '15');
    expect(box.queryByText(/hozirgi kurs/)).toBeNull();
    type(/Yangi chegara/, '12,4'); // 3.6 is 12.5% above 3.2
    expect(box.getByText(/hozirgi kurs \(3\.6\) o‘tmaydi/)).toHaveTextContent('3.2 – 3.6');
    expect(submit()).toBeEnabled();
    fireEvent.click(submit());
    await waitFor(() => expect(setFxJumpLimit).toHaveBeenCalled());
    const [body] = vi.mocked(setFxJumpLimit).mock.calls[0] ?? [];
    expect(body).toEqual({ maxJumpBps: 1240, reason: REASON });
    expect(requestConfirmation).not.toHaveBeenCalled();
  });

  it('the same limit, outside 5-30% or not a percent cannot be sent', async () => {
    const { box, type, submit } = await openDialog();
    type(/Yangi chegara/, '20');
    expect(box.getByText('Bu chegara hozir ham amalda')).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    for (const bad of ['4,99', '30.01', 'abc', '1e1', '-20']) {
      type(/Yangi chegara/, bad);
      fireEvent.blur(box.getByRole('textbox', { name: /Yangi chegara/ }));
      expect(box.getByText('Foiz 5 va 30 orasida bo‘lsin')).toBeInTheDocument();
      expect(submit()).toBeDisabled();
    }
  });

  it('another owner lowered it meanwhile: the API asks for the code, the step opens', async () => {
    const { box, type, submit } = await openDialog();
    vi.mocked(setFxJumpLimit).mockRejectedValueOnce(refusal('otp', 'OTP_REQUIRED'));
    type(/Yangi chegara/, '15');
    fireEvent.click(submit());
    expect(await box.findByRole('button', { name: 'Kodni olish' })).toBeInTheDocument();
  });

  it('the code turns out not to be needed: it can be sent without one', async () => {
    const user = userEvent.setup();
    const { box, type, submit } = await openDialog();
    vi.mocked(requestConfirmation).mockRejectedValueOnce(refusal('action', 'OTP_NOT_REQUIRED'));
    type(/Yangi chegara/, '25');
    await user.click(await box.findByRole('button', { name: 'Kodni olish' }));
    await waitFor(() => expect(submit()).toBeEnabled());
  });
});

describe('the model', () => {
  it('limitRefusesCurrent follows the sync’s own rule; nothing to judge: no warning', () => {
    expect(limitRefusesCurrent(TON, 1250)).toBe(false);
    expect(limitRefusesCurrent(TON, 1249)).toBe(true);
    expect(limitRefusesCurrent({ ...TON, anchors: null }, 500)).toBe(false);
    expect(limitRefusesCurrent({ ...TON, current: null }, 500)).toBe(false);
  });

  it('typedLimit and plainRate', () => {
    expect(typedLimit('', LIMIT)).toEqual({ kind: 'empty' });
    expect(typedLimit('5', LIMIT)).toEqual({ kind: 'lower', bps: 500 });
    expect(typedLimit('30', LIMIT)).toEqual({ kind: 'raise', bps: 3000 });
    const shown = ['1.37200000', '12650', '100', '3.00', '0.50'].map(plainRate);
    expect(shown).toEqual(['1.372', '12650', '100', '3', '0.5']);
  });
});
