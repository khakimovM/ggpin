import ru from '@repo/i18n/ru.json';
import uz from '@repo/i18n/uz.json';
import {
  buildPayLink,
  type IntentStatus,
  type MiniAppTopupIntent,
  type MiniAppTopupIntentCreated,
  type PaymentMethodsResponse,
  type TopupIntent,
  type TopupIntentCreated,
} from '@repo/shared';
import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { z } from 'zod';
import { env } from '../../../env';
import type { ApiRequest } from '../../../lib/api/http';
import { renderApp, testQueryClient } from '../../auth/__tests__/test-utils';
import {
  createFakeWebApp,
  installWebApp,
  type FakeWebApp,
} from '../../../telegram/__tests__/fake-webapp';
import { TopupScreen } from '../TopupScreen';
import { TopupWaiting } from '../TopupWaiting';

// The Mini App top-up after the owner's 2026-12-02 decision: Telegram blocks bots whose Mini App
// shows card numbers, so the payment is made on the site. The fake API answers exactly as the real
// one does for a Mini App session (`card: null` in every status, docs/04; every answer goes through
// the schema the client passes). `serverCard` makes it send the card instead: the Mini App must
// refuse such an answer (fail closed, D-84) and never put the card on the screen or in its cache.

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  getWallet: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
}));
vi.mock('../../../lib/api/client', () => ({ apiFetch: mocks.apiFetch }));
vi.mock('../../../lib/api/me', () => ({ getWallet: mocks.getWallet, getMe: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
  useSearchParams: () => new URLSearchParams(),
  usePathname: () => '/tg/topup',
}));

const ID = 'cm3intent00000000000000001';
const PAN = '9999000000000001';
const HOLDER = 'TEST H.';
const CARD = { bank: 'HUMO', number: PAN, holderName: HOLDER } as const;
const token = (n: number) => `tgPayToken${String(n).repeat(33)}`.slice(0, 43);
const linkWith = (n: number) => buildPayLink(env.NEXT_PUBLIC_SITE_URL, ID, token(n), 'uz');
const METHODS: PaymentMethodsResponse = [
  {
    code: 'P2P_CARD',
    available: true,
    banks: [
      { bank: 'HUMO', available: true },
      { bank: 'UZCARD', available: true },
    ],
    minTiyin: '500000',
    maxTiyin: '200000000',
    stepTiyin: '100000',
  },
];

let serverCard: typeof CARD | null = null;

function intent(status: IntentStatus): TopupIntent | MiniAppTopupIntent {
  const paid = status === 'PAID';
  return {
    intentId: ID,
    status,
    baseAmountTiyin: '5000000',
    payAmountTiyin: '5037700',
    card: status === 'PENDING' ? serverCard : null,
    expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    paidAt: paid ? new Date().toISOString() : null,
    creditedTiyin: paid ? '5037700' : null,
    currency: 'UZS',
  };
}

function created(): TopupIntentCreated | MiniAppTopupIntentCreated {
  const { intentId, baseAmountTiyin, payAmountTiyin, expiresAt } = intent('PENDING');
  return {
    intentId,
    status: 'PENDING',
    baseAmountTiyin,
    payAmountTiyin,
    card: serverCard,
    expiresAt,
    redirectUrl: linkWith(1),
    currency: 'UZS',
  };
}

/** The fake server: one answer per `METHOD path`, parsed by the schema the client passes. */
let routes: Record<string, () => unknown>;
let app: FakeWebApp;

beforeEach(() => {
  mocks.apiFetch.mockReset();
  mocks.getWallet.mockReset();
  mocks.replace.mockReset();
  mocks.push.mockReset();
  mocks.getWallet.mockResolvedValue({ balanceTiyin: '8540000', coins: '0', currency: 'UZS' });
  serverCard = null;
  routes = {
    'GET /payments/methods': () => METHODS,
    'GET /payments/intents': () => [],
    [`GET /payments/intents/${ID}`]: () => intent('PENDING'),
    'POST /payments/intents': created,
  };
  mocks.apiFetch.mockImplementation((request: ApiRequest, schema: z.ZodType) => {
    const route = routes[`${request.method ?? 'GET'} ${request.path}`];
    if (route === undefined) return Promise.reject(new Error(`unexpected ${request.path}`));
    return Promise.resolve(schema.parse(route()));
  });
  app = createFakeWebApp();
  installWebApp(app);
});
afterEach(() => {
  delete window.Telegram;
});

const calls = (method: string, path: string) =>
  mocks.apiFetch.mock.calls
    .map((args: unknown[]) => args[0] as ApiRequest)
    .filter((request) => (request.method ?? 'GET') === method && request.path === path);

/** The card must be nowhere: not on the screen, not in a query cache entry. */
function expectNoCard(client: ReturnType<typeof testQueryClient>) {
  const page = document.body.textContent ?? '';
  expect(page).not.toContain(PAN);
  expect(page).not.toContain(PAN.slice(0, 4));
  expect(page).not.toContain(HOLDER);
  expect(document.body.innerHTML).not.toContain(PAN);
  const cached = JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .map((q) => q.state.data),
  );
  expect(cached).not.toContain(PAN);
  expect(cached).not.toContain(HOLDER);
  expect(cached).not.toContain('"card"');
}

describe('Mini App top-up: the amount screen', () => {
  it('says the payment is made on the site and opens exactly the redirectUrl', async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    renderApp(<TopupScreen />, { client });
    expect(await screen.findByTestId('topup-site-note')).toHaveTextContent(uz.tg.topup.site.note);
    await user.type(screen.getByRole('textbox', { name: uz.store.topup.amount.label }), '50000');
    const pay = screen.getByRole('button', { name: /^Saytda to‘lash · 50.000.so‘m$/ });
    await user.click(pay);

    await waitFor(() => expect(app.openLink).toHaveBeenCalledTimes(1));
    expect(app.openLink).toHaveBeenCalledWith(linkWith(1));
    expect(calls('POST', '/payments/intents')).toHaveLength(1);
    expect(mocks.replace).toHaveBeenCalledWith(`/tg/topup/${ID}`);
    expectNoCard(client);
  });

  it('the note and the button are in Russian too', async () => {
    renderApp(<TopupScreen />, { locale: 'ru' });
    expect(await screen.findByTestId('topup-site-note')).toHaveTextContent(ru.tg.topup.site.note);
    expect(screen.getByRole('button', { name: ru.tg.topup.site.pay })).toBeDisabled();
  });

  it('a request that already waits is offered without its card', async () => {
    routes['GET /payments/intents'] = () => [intent('PENDING')];
    const client = testQueryClient();
    renderApp(<TopupScreen />, { client });
    const sheet = await screen.findByRole('dialog', { name: uz.store.topup.pending.title });
    expect(sheet).toHaveTextContent(/50.377.so‘m/);
    expect(screen.getByRole('button', { name: uz.store.topup.pending.open })).toBeVisible();
    expect(document.body).toHaveTextContent(/50.377.so‘m/);
    expectNoCard(client);
  });
});

describe('Mini App top-up: the waiting screen', () => {
  it('shows the amount, the time and the status, and never the card', async () => {
    const client = testQueryClient();
    renderApp(<TopupWaiting intentId={ID} />, { client });
    expect(await screen.findByText(uz.tg.topup.waiting.title)).toBeVisible();
    expect(screen.getByText(uz.tg.topup.waiting.toPay)).toBeVisible();
    expect(document.body).toHaveTextContent(/50.377.so‘m/);
    expect(screen.getByTestId('topup-left')).toHaveTextContent(/^(29|30):\d\d qoldi$/);
    expect(screen.getByText(uz.tg.topup.waiting.status)).toBeVisible();
    expect(screen.queryByRole('button', { name: /nusx|копир|copy/i })).toBeNull();
    expectNoCard(client);
  });

  it('"reopen" asks for a fresh link every time and opens exactly that one', async () => {
    const user = userEvent.setup();
    let issued = 1;
    routes[`POST /payments/intents/${ID}/pay-link`] = () => {
      issued += 1;
      return { redirectUrl: linkWith(issued), expiresAt: intent('PENDING').expiresAt };
    };
    renderApp(<TopupWaiting intentId={ID} />);
    const reopen = await screen.findByRole('button', { name: uz.tg.topup.waiting.reopenPayPage });
    await user.click(reopen);
    await waitFor(() => expect(app.openLink).toHaveBeenCalledTimes(1));
    expect(app.openLink).toHaveBeenLastCalledWith(linkWith(2));
    await waitFor(() => expect(reopen).toBeEnabled());
    await user.click(reopen);
    await waitFor(() => expect(app.openLink).toHaveBeenCalledTimes(2));
    // The first link is dead once a new one is issued: the second press never reuses it.
    expect(app.openLink).toHaveBeenLastCalledWith(linkWith(3));
    expect(calls('POST', `/payments/intents/${ID}/pay-link`)).toHaveLength(2);
  });

  it('when the payment is confirmed: the credited screen and the new balance', async () => {
    const client = testQueryClient();
    renderApp(<TopupWaiting intentId={ID} />, { client });
    expect(await screen.findByText(uz.tg.topup.waiting.title)).toBeVisible();
    routes[`GET /payments/intents/${ID}`] = () => intent('PAID');
    mocks.getWallet.mockResolvedValue({ balanceTiyin: '13577700', coins: '0', currency: 'UZS' });
    // Coming back from the browser asks again at once (no 5 s wait).
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await screen.findByText(uz.tg.topup.credited.title)).toBeVisible();
    await waitFor(() => expect(document.body).toHaveTextContent(/Balans: 135.777.so‘m/));
    expectNoCard(client);
  });

  it('cancel asks first, then the request reads cancelled', async () => {
    const user = userEvent.setup();
    routes[`POST /payments/intents/${ID}/cancel`] = () => ({ intentId: ID, status: 'CANCELLED' });
    const client = testQueryClient();
    renderApp(<TopupWaiting intentId={ID} />, { client });
    await user.click(await screen.findByRole('button', { name: uz.tg.topup.waiting.cancel }));
    routes[`GET /payments/intents/${ID}`] = () => intent('CANCELLED');
    await user.click(await screen.findByRole('button', { name: uz.store.topup.cancelDialog.yes }));
    expect(await screen.findByText(uz.tg.topup.cancelled.title)).toBeVisible();
    expect(calls('POST', `/payments/intents/${ID}/cancel`)).toHaveLength(1);
    expectNoCard(client);
  });
});

const hasError = (client: ReturnType<typeof testQueryClient>) =>
  client
    .getQueryCache()
    .getAll()
    .some((q) => q.state.status === 'error');

describe('Mini App top-up when an answer carries the card: refused (fail closed)', () => {
  beforeEach(() => {
    serverCard = CARD;
  });

  it('create: the 201 with a card is refused, no page is opened and nothing holds the card', async () => {
    const user = userEvent.setup();
    const client = testQueryClient();
    renderApp(<TopupScreen />, { client });
    await user.type(
      await screen.findByRole('textbox', { name: uz.store.topup.amount.label }),
      '50000',
    );
    await user.click(screen.getByRole('button', { name: /^Saytda to‘lash · 50.000.so‘m$/ }));
    await waitFor(() => expect(calls('POST', '/payments/intents')).toHaveLength(1));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /Saytda to‘lash/ })).toBeEnabled(),
    );
    expect(app.openLink).not.toHaveBeenCalled();
    expect(mocks.replace).not.toHaveBeenCalled();
    expectNoCard(client);
  });

  it('a waiting request listed with its card is refused: no sheet, no card', async () => {
    routes['GET /payments/intents'] = () => [intent('PENDING')];
    const client = testQueryClient();
    renderApp(<TopupScreen />, { client });
    await waitFor(() => expect(calls('GET', '/payments/intents')).toHaveLength(1));
    await waitFor(() => expect(hasError(client)).toBe(true));
    expect(screen.queryByRole('dialog', { name: uz.store.topup.pending.title })).toBeNull();
    expectNoCard(client);
  });

  it('the waiting screen refuses an answer with the card and never shows it', async () => {
    const client = testQueryClient();
    renderApp(<TopupWaiting intentId={ID} />, { client });
    await waitFor(() => expect(calls('GET', `/payments/intents/${ID}`).length).toBeGreaterThan(0));
    await waitFor(() => expect(hasError(client)).toBe(true));
    expect(screen.queryByText(uz.tg.topup.waiting.toPay)).toBeNull();
    expectNoCard(client);
  });
});
