import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type ApiErrorCode } from '../../../lib/api/errors';
import { buyButtons, expectBuy, MLBB, open, resetApi, TOKEN } from './product-test-kit';

// The game form: an id and a zone, checked together, and packages in groups.

const api = vi.hoisted(() => ({
  getProduct: vi.fn(),
  validateRecipient: vi.fn(),
  createQuote: vi.fn(),
  getMe: vi.fn(),
  getWallet: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }));
vi.mock('../../../lib/api/catalog', () => ({ getProduct: api.getProduct }));
vi.mock('../../../lib/api/recipients', () => ({ validateRecipient: api.validateRecipient }));
vi.mock('../../../lib/api/quotes', () => ({ createQuote: api.createQuote }));
vi.mock('../../../lib/api/me', () => ({ getMe: api.getMe, getWallet: api.getWallet }));

const SLUG = 'mobile-legends';
const userId = () => screen.getByRole('textbox', { name: 'User ID' });
const zoneId = () => screen.getByRole('textbox', { name: 'Zone ID' });
const checkButton = () => screen.getByRole('button', { name: 'Tekshirish' });

function setup(): void {
  resetApi(api);
  api.getProduct.mockResolvedValue(MLBB);
  api.validateRecipient.mockResolvedValue({
    recipientToken: TOKEN,
    displayName: 'SardorPRO',
    warnings: [],
  });
}
async function openGame() {
  const user = userEvent.setup();
  const view = open(SLUG);
  await screen.findByRole('textbox', { name: 'User ID' }, { timeout: 25_000 });
  return { user, view };
}
async function pasteInto(
  user: ReturnType<typeof userEvent.setup>,
  field: HTMLElement,
  text: string,
) {
  await user.click(field);
  await user.paste(text);
}

// The cold first render is paid here, not by the first test (see ProductScreen.recipient.test.tsx).
beforeAll(async () => {
  setup();
  (await openGame()).view.unmount();
}, 30_000);
beforeEach(setup);

it('from a pasted account to checkout: both values sent, shown and confirmed', async () => {
  const { user } = await openGame();
  expect(checkButton()).toBeDisabled();
  expect(userId()).toHaveAttribute('inputmode', 'numeric');
  expect(screen.getByText('Faqat Global serverdagi akkauntlar uchun')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'O‘zim' })).toBeNull();

  // A paste replaces what either field held; the digits never run together.
  await user.type(userId(), '99');
  await pasteInto(user, userId(), '12345678 (0234)');
  expect(userId()).toHaveValue('12345678');
  expect(zoneId()).toHaveValue('0234');
  await user.click(checkButton());
  expect(api.validateRecipient.mock.calls[0]?.[0]).toEqual({
    productId: 'p_mlbb',
    input: { playerId: '12345678', zone: '0234' },
  });

  expect(await screen.findByText('To‘g‘ri akkauntmi? Tasdiqlang')).toBeInTheDocument();
  expect(screen.getByText('SardorPRO')).toBeInTheDocument();
  expect(screen.getByText('ID 12345678 (0234)')).toBeInTheDocument();
  // The rule of the product is still there while the player is being confirmed.
  expect(screen.getByText('Faqat Global serverdagi akkauntlar uchun')).toBeInTheDocument();
  await user.click(screen.getByRole('radio', { name: /86 olmos/ }));
  expect(api.createQuote).not.toHaveBeenCalled();

  await user.click(screen.getByRole('button', { name: 'Ha, shu' }));
  await waitFor(() => expectBuy(true));
  const summary = screen.getByRole('region', { name: 'Buyurtma xulosasi' });
  expect(within(summary).getByText('User ID')).toBeInTheDocument();
  expect(within(summary).getByText('12345678 (0234)')).toBeInTheDocument();
  const [buy] = buyButtons();
  if (buy === undefined) throw new Error('no buy button');
  await user.click(buy);
  expect(await screen.findByRole('dialog', { name: 'Buyurtmani tasdiqlang' })).toHaveTextContent(
    'SardorPRO · ID 12345678 (0234)',
  );
});

it('going back and changing only the zone takes the confirmation away', async () => {
  const { user } = await openGame();
  await pasteInto(user, zoneId(), '12345678 (1234)');
  await user.click(checkButton());
  await user.click(await screen.findByRole('button', { name: 'Ha, shu' }));
  await user.click(screen.getByRole('radio', { name: /86 olmos/ }));
  await waitFor(() => expectBuy(true));
  await user.click(screen.getByRole('button', { name: 'O‘zgartirish' }));
  expectBuy(false);
  expect(userId()).toHaveValue('12345678');
  await user.type(zoneId(), '5');
  expectBuy(false);
  const token = 'N'.repeat(43);
  api.validateRecipient.mockResolvedValue({
    recipientToken: token,
    displayName: 'OtherPlayer',
    warnings: [],
  });
  await user.click(checkButton());
  expect(api.validateRecipient.mock.lastCall?.[0]).toMatchObject({ input: { zone: '12345' } });
  // The new player's token prices the order, never the first one's.
  await user.click(await screen.findByRole('button', { name: 'Ha, shu' }));
  await waitFor(() => expectBuy(true));
  expect(api.createQuote).toHaveBeenCalledTimes(2);
  expect(api.createQuote.mock.calls[0]?.[0]).toMatchObject({ recipientToken: TOKEN });
  expect(api.createQuote.mock.lastCall?.[0]).toMatchObject({ recipientToken: token });
});

it('a game without zones says its region too, also beside the found player', async () => {
  const [playerId] = MLBB.inputSchema;
  if (playerId === undefined) throw new Error('no field');
  api.getProduct.mockResolvedValue({ ...MLBB, inputSchema: [playerId] });
  const { user } = await openGame();
  expect(screen.getByText('Faqat Global serverdagi akkauntlar uchun')).toBeInTheDocument();
  await user.type(userId(), '12345678');
  await user.click(checkButton());
  expect(await screen.findByText('To‘g‘ri akkauntmi? Tasdiqlang')).toBeInTheDocument();
  expect(screen.getByText('Faqat Global serverdagi akkauntlar uchun')).toBeInTheDocument();
});

describe('what cannot be sent', () => {
  it('an ambiguous text stays as it is, with an error, and never reaches the server', async () => {
    const { user } = await openGame();
    await pasteInto(user, userId(), '12345678 1234');
    expect(userId()).toHaveValue('12345678 1234');
    expect(zoneId()).toHaveValue('');
    expect(screen.getByRole('alert')).toHaveTextContent('User ID: faqat raqam kiriting');
    expect(userId()).toHaveAttribute('aria-invalid', 'true');
    expect(userId()).toHaveAccessibleDescription(/User ID: faqat raqam kiriting/);
    expect(zoneId()).not.toHaveAttribute('aria-invalid');
    expect(zoneId()).not.toHaveAttribute('aria-describedby');
    await user.click(checkButton());
    expect(api.validateRecipient).not.toHaveBeenCalled();
  });

  it('a wrong length is named after "Tekshirish", per field', async () => {
    const { user } = await openGame();
    await user.type(userId(), '123');
    expect(screen.queryByRole('alert')).toBeNull();
    await user.click(checkButton());
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('User ID 6–12 ta raqamdan iborat bo‘ladi');
    expect(alert).toHaveTextContent('Zone ID 3–5 ta raqamdan iborat bo‘ladi');
    expect(api.validateRecipient).not.toHaveBeenCalled();
  });
});

it.each<[ApiErrorCode, number, string]>([
  ['RECIPIENT_INVALID', 422, 'Bu ID qabul qilinmadi. Raqamlarni tekshiring.'],
  ['RECIPIENT_NOT_FOUND', 422, 'Bunday ID bilan o‘yinchi topilmadi. IDni tekshiring.'],
  [
    'RECIPIENT_CHECK_UNAVAILABLE',
    503,
    'Tekshirish vaqtincha ishlamayapti. Birozdan so‘ng urinib ko‘ring.',
  ],
  ['RATE_LIMITED', 429, 'O‘yinchini tekshirish hozir band. Bir oz kutib, qayta urinib ko‘ring.'],
])('%s speaks about a player', async (code, status, text) => {
  api.validateRecipient.mockRejectedValue(new ApiError({ status, code, retryAfterSec: 5 }));
  const { user } = await openGame();
  await pasteInto(user, userId(), '12345678 (1234)');
  await user.click(checkButton());
  expect(await screen.findByRole('alert')).toHaveTextContent(text);
});

it('diamonds come before the passes although a pass has quantity 1, and tabs switch them', async () => {
  const { user } = await openGame();
  const tabs = within(screen.getByRole('radiogroup', { name: 'Paket guruhlari' })).getAllByRole(
    'radio',
  );
  expect(tabs.map((tab) => tab.textContent)).toEqual(['Olmoslar', 'Obunalar']);
  expect(screen.getByRole('radio', { name: /172 olmos/ })).toBeInTheDocument();
  expect(screen.queryByRole('radio', { name: /Haftalik olmos/ })).toBeNull();
  await user.click(screen.getByRole('radio', { name: 'Obunalar' }));
  expect(screen.getByRole('radio', { name: /Haftalik olmos/ })).toBeInTheDocument();
  expect(screen.queryByRole('radio', { name: /172 olmos/ })).toBeNull();
});

it('a selected tab pressed again stays, and packages without a group have a tab of their own', async () => {
  const [pass, ...diamonds] = MLBB.skus;
  if (pass === undefined) throw new Error('no pass');
  api.getProduct.mockResolvedValue({ ...MLBB, skus: [{ ...pass, tab: null }, ...diamonds] });
  const { user } = await openGame();
  const tab = (name: string) => screen.getByRole('radio', { name });
  await user.click(tab('Olmoslar'));
  expect(tab('Olmoslar')).toHaveAttribute('aria-checked', 'true');
  expect(screen.getByRole('radio', { name: /172 olmos/ })).toBeInTheDocument();

  await user.click(tab('Boshqalar'));
  expect(tab('Boshqalar')).toHaveAttribute('aria-checked', 'true');
  expect(tab('Olmoslar')).toHaveAttribute('aria-checked', 'false');
  expect(screen.getByRole('radio', { name: /Haftalik olmos/ })).toBeInTheDocument();
});
