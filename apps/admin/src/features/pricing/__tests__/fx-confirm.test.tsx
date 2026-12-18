// «Kursni tasdiqlash»: the owner sees the newest rates and their age, types the rate twice, and
// gives a code only when the API asks for one. The API is faked; it alone judges the jump rule.
import { LIVE_FX_SOURCES, type AdminFxRate, type AdminFxSetResponse } from '@repo/shared';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestConfirmation } from '../../../lib/api/confirmations';
import { ApiError } from '../../../lib/api/errors';
import { listFxHistory } from '../../../lib/api/reads';
import { setFxRate } from '../../../lib/api/writes-fx';
import { asOwner, typeCode } from '../../admins/__tests__/admins-kit';
import { CurrentRates } from '../CurrentRates';

vi.mock('../../../lib/api/reads', async (original) => ({
  ...(await original<typeof import('../../../lib/api/reads')>()),
  listFxHistory: vi.fn(),
}));
vi.mock('../../../lib/api/writes-fx', () => ({ setFxRate: vi.fn() }));
vi.mock('../../../lib/api/confirmations', () => ({ requestConfirmation: vi.fn() }));

const REASON = 'TON bozorda keskin oshdi, birjada tekshirildi';
const OPEN = 'Kursni tasdiqlash: TON/USDT';
const SETTINGS = [
  { key: 'FX_MAX_AGE_MS', value: '1800000', unit: 'MS', source: 'constant' },
  { key: 'FX_MAX_JUMP_BPS', value: '1000', unit: 'BPS', source: 'constant' },
] as const;
const RATE = { USDT_UZS: '12650', TON_USDT: '2', TON_UZS: '25300' } as const;

function row(pair: AdminFxRate['pair'], minutes: number, rate: string = RATE[pair]): AdminFxRate {
  const createdAt = new Date(Date.now() - minutes * 60_000 - 5_000).toISOString();
  // Each pair's own live label: the warning compares with the pair's live row (M-1).
  const source = pair === 'TON_USDT' ? LIVE_FX_SOURCES.TON_USDT : LIVE_FX_SOURCES.USDT_UZS;
  return { id: `mk${pair}`, pair, rate, source, createdAt };
}

function serve(minutes: number) {
  vi.mocked(listFxHistory).mockImplementation((query) => {
    const pair = query.pair as AdminFxRate['pair'];
    const meta = { page: 1, limit: 1, total: 1 };
    return Promise.resolve({ items: [row(pair, pair === 'USDT_UZS' ? 2 : minutes)], meta });
  });
}

function answer(over: Partial<AdminFxSetResponse> = {}): AdminFxSetResponse {
  const fxRate = row('TON_USDT', 0, '2.3');
  return { fxRate, derived: row('TON_UZS', 0), auditId: 'a1', applied: true, ...over };
}

const refusal = (path: string, code: string) =>
  new ApiError({
    status: 400,
    code: 'VALIDATION_ERROR',
    fromServer: true,
    details: { fields: [{ path, code }] },
  });

async function openDialog() {
  asOwner(<CurrentRates settings={[...SETTINGS]} />);
  fireEvent.click(await screen.findByRole('button', { name: OPEN }));
  const dialog = screen.getByRole('dialog', { name: OPEN });
  const box = within(dialog);
  const type = (name: RegExp, value: string) =>
    fireEvent.change(box.getByRole('textbox', { name }), { target: { value } });
  return {
    dialog,
    box,
    type,
    fill: (rate = '2,3', again = rate) => {
      type(/Yangi kurs/, rate);
      type(/Kursni qayta kiriting/, again);
      type(/Sabab/, REASON);
    },
    submit: () => box.getByRole('button', { name: 'Tasdiqlash' }),
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  serve(20);
  vi.mocked(setFxRate).mockReset().mockResolvedValue(answer());
  vi.mocked(requestConfirmation)
    .mockReset()
    .mockResolvedValue({ challengeId: 'ch_fx', expiresInSec: 180 });
});

describe('the rates and their warning', () => {
  it('a rate that stopped refreshing: what will stop and in how many minutes', async () => {
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    expect(
      await screen.findByText(/10 daqiqadan keyin o‘chadi: Telegram Stars va Premium/),
    ).toBeInTheDocument();
    expect(screen.getByText(/TON\/USDT, TON\/UZS kursi oxirgi 20 daqiqada/)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('past the limit the prices are off now; fresh rates say nothing', async () => {
    serve(31);
    const { unmount } = asOwner(<CurrentRates settings={[...SETTINGS]} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Narxlar hozir o‘chiq, sotuv to‘xtagan: Telegram Stars va Premium',
    );
    unmount();
    serve(3);
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    expect(await screen.findAllByText('Yangi')).toHaveLength(3);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('without fx.set there is no button, and the line points to the owner', async () => {
    serve(31);
    asOwner(<CurrentRates settings={[...SETTINGS]} />, ['fx.set']);
    expect(await screen.findByRole('alert')).toHaveTextContent('Egaga xabar bering');
    expect(screen.queryByRole('button', { name: /Kursni tasdiqlash/ })).toBeNull();
  });

  it('TON/UZS is derived: no button of its own', async () => {
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    const buttons = await screen.findAllByRole('button', { name: /Kursni tasdiqlash/ });
    expect(buttons.map((one) => one.getAttribute('aria-label'))).toEqual([
      'Kursni tasdiqlash: USDT/UZS',
      OPEN,
    ]);
  });

  it('a failed read: the error and a retry', async () => {
    vi.mocked(listFxHistory).mockRejectedValue(
      new ApiError({ status: 500, code: 'INTERNAL_ERROR', fromServer: true }),
    );
    asOwner(<CurrentRates settings={[...SETTINGS]} />);
    const retry = await screen.findByRole('button', { name: /Qayta/ });
    serve(3);
    fireEvent.click(retry);
    expect(await screen.findByText('12650')).toBeInTheDocument();
  });
});

describe('the dialog', { timeout: 30_000 }, () => {
  it('shows the last rate, its source, age and the difference; warns over the jump limit', async () => {
    const { dialog, box, type } = await openDialog();
    expect(dialog).toHaveTextContent('Oxirgi kurs2');
    expect(dialog).toHaveTextContent('ManbasiJonli manba');
    expect(dialog).toHaveTextContent('Yoshi20 daqiqa oldin');
    type(/Yangi kurs/, '2,1');
    expect(dialog).toHaveTextContent('Farq+5%');
    expect(box.queryByText(/10% dan ko‘p farq qiladi/)).toBeNull();
    type(/Yangi kurs/, '1,7');
    expect(dialog).toHaveTextContent('Farq−15%');
    expect(await box.findByText(/Jonli kursdan 10% dan ko‘p farq qiladi/)).toBeInTheDocument();
  });

  it('warns against the live rate, not the owner’s newer row (a chain of small steps)', async () => {
    const owner = { ...row('TON_USDT', 2, '1.9'), id: 'mkown', source: 'manual' };
    vi.mocked(listFxHistory).mockImplementation((query) => {
      const pair = query.pair as AdminFxRate['pair'];
      const items = pair === 'TON_USDT' ? [owner, row(pair, 20, '2.2')] : [row(pair, 2)];
      return Promise.resolve({ items, meta: { page: 1, limit: 100, total: items.length } });
    });
    const { dialog, box, type } = await openDialog();
    expect(dialog).toHaveTextContent('Oxirgi kurs1.9');
    type(/Yangi kurs/, '1,95'); // +2.6% from the owner's 1.9, -11.4% from the live 2.2
    expect(await box.findByText(/Jonli kursdan 10% dan ko‘p farq qiladi/)).toBeInTheDocument();
    type(/Yangi kurs/, '2,1');
    expect(box.queryByText(/10% dan ko‘p farq qiladi/)).toBeNull();
  });

  it('cannot be sent until the rate is typed twice, the same, inside the bounds', async () => {
    const { box, fill, type, submit } = await openDialog();
    fill('2,3', '2,4');
    expect(box.getByText('Kurs birinchisiga mos emas')).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    type(/Kursni qayta/, '2.3');
    expect(submit()).toBeEnabled();
    fill('83');
    fireEvent.blur(box.getByRole('textbox', { name: /Yangi kurs/ }));
    expect(box.getByText('Kurs 0.5 va 50 orasida bo‘lsin')).toBeInTheDocument();
    expect(submit()).toBeDisabled();
    expect(setFxRate).not.toHaveBeenCalled();
  });

  it('no code asked: sent once, then the rates are read again', async () => {
    const { fill, submit } = await openDialog();
    const reads = vi.mocked(listFxHistory).mock.calls.length;
    fill('2,1');
    fireEvent.click(submit());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(vi.mocked(setFxRate).mock.calls[0]?.[0]).toEqual({
      pair: 'TON_USDT',
      rate: '2.1',
      confirmRate: '2.1',
      reason: REASON,
    });
    expect(requestConfirmation).not.toHaveBeenCalled();
    expect(await screen.findByText('TON/USDT: 2.3')).toBeInTheDocument();
    await waitFor(() => expect(vi.mocked(listFxHistory).mock.calls.length).toBeGreaterThan(reads));
  });

  it('the API asks for a code: bound to the pair and the rate, sent with the same key', async () => {
    const user = userEvent.setup();
    const { box, fill, submit } = await openDialog();
    vi.mocked(setFxRate).mockRejectedValueOnce(refusal('otp', 'OTP_REQUIRED'));
    fill();
    expect(box.queryByRole('button', { name: 'Kodni olish' })).toBeNull();
    await user.click(submit());
    await typeCode(user);
    expect(requestConfirmation).toHaveBeenCalledWith({
      action: 'fx.set',
      pair: 'TON_USDT',
      rate: '2.3',
    });
    await waitFor(() => expect(submit()).toBeEnabled());
    await user.click(submit());
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [first, second] = vi.mocked(setFxRate).mock.calls;
    expect(second?.[0]).toMatchObject({ otp: { challengeId: 'ch_fx', code: '123456' } });
    expect(second?.[1]).toBe(first?.[1]);
  });

  it('another rate drops the code; the code step asks again only if the API does', async () => {
    const user = userEvent.setup();
    const { box, fill, submit } = await openDialog();
    vi.mocked(setFxRate).mockRejectedValueOnce(refusal('otp', 'OTP_REQUIRED'));
    fill();
    await user.click(submit());
    await typeCode(user);
    fill('2,4');
    expect(box.queryByRole('button', { name: 'Kodni olish' })).toBeNull();
    expect(box.queryByRole('textbox', { name: 'Kod, 1-raqam' })).toBeNull();
    await user.click(submit());
    await waitFor(() => expect(setFxRate).toHaveBeenCalledTimes(2));
    expect(vi.mocked(setFxRate).mock.calls[1]?.[0]).not.toHaveProperty('otp');
  });

  it('the code turns out not to be needed: it can be sent without one', async () => {
    const user = userEvent.setup();
    const { box, fill, submit } = await openDialog();
    vi.mocked(setFxRate).mockRejectedValueOnce(refusal('otp', 'OTP_REQUIRED'));
    vi.mocked(requestConfirmation).mockRejectedValueOnce(refusal('action', 'OTP_NOT_REQUIRED'));
    fill();
    await user.click(submit());
    await user.click(await box.findByRole('button', { name: 'Kodni olish' }));
    expect(await box.findByText(/hozir kod kerak emas/)).toBeInTheDocument();
    expect(submit()).toBeEnabled();
  });

  it.each([
    ['confirmRate', 'RATE_MISMATCH', /Qayta kiritilgan kurs/],
    ['rate', 'OUT_OF_BOUNDS', /ruxsat etilgan chegaradan tashqarida/],
    ['rate', 'DERIVED_OUT_OF_BOUNDS', /TON\/UZS ruxsat etilgan/],
    ['rate', 'TOO_SOON', /Bir daqiqadan keyin/],
    ['clock', 'CLOCK_SKEW', /Server soati noto‘g‘ri/],
  ])('%s %s keeps the dialog open and says why', async (path, code, text) => {
    const { box, fill, submit } = await openDialog();
    vi.mocked(setFxRate).mockRejectedValueOnce(refusal(path, code));
    fill();
    fireEvent.click(submit());
    expect(await box.findByRole('alert')).toHaveTextContent(text);
  });

  it('TON/UZS could not be derived: the owner is told to confirm the other pair too', async () => {
    const { fill, submit } = await openDialog();
    vi.mocked(setFxRate).mockResolvedValueOnce(answer({ derived: null }));
    fill();
    fireEvent.click(submit());
    expect(await screen.findByText(/USDT\/UZS kursini ham tasdiqlang/)).toBeInTheDocument();
  });
});
