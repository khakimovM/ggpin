import {
  MiniAppTopupIntentCreatedSchema,
  MiniAppTopupIntentSchema,
  PayViewSchema,
  TopupIntentCreatedSchema,
  TopupIntentSchema,
} from '@repo/shared';
import { newKey, tokenOf, usePaymentsE2e, type Reply } from './payments-e2e.helpers';

// Owner, 2026-12-02: Telegram blocks bots whose Mini App shows card numbers, so the Mini App pays
// on the site. The session channel comes from the verified token (UserAuthGuard), not from any
// client header: a Mini App (`tg` bearer) session gets `card: null` from every intent route,
// PENDING included; a web (cookie) session and the pay page (pay token) still get the full card.
const e2e = usePaymentsE2e();

function dataOf(res: Reply, status = 200): unknown {
  expect(res.status).toBe(status);
  return res.body.data;
}

/** The raw JSON must not carry the PAN anywhere, not only under `card`. */
function expectNoPan(res: Reply, pan: string): void {
  expect(JSON.stringify(res.body)).not.toContain(pan);
}

describe('intent answers by session channel (card only outside the Mini App)', () => {
  it('Mini App session: create, its replay, list and get answer card null while PENDING; pay-link unchanged', async () => {
    const card = await e2e.card();
    const user = await e2e.newUser();
    const key = newKey();

    const createdRes = await e2e.create(user, undefined, key);
    const created = MiniAppTopupIntentCreatedSchema.parse(dataOf(createdRes, 201));
    expect(created).toMatchObject({ status: 'PENDING', card: null });
    expectNoPan(createdRes, card.pan);

    const replayRes = await e2e.create(user, undefined, key);
    const replay = MiniAppTopupIntentCreatedSchema.parse(dataOf(replayRes, 201));
    expect(replay).toMatchObject({ intentId: created.intentId, card: null });
    expectNoPan(replayRes, card.pan);

    const oneRes = await e2e.get(`/payments/intents/${created.intentId}`, user);
    expect(MiniAppTopupIntentSchema.parse(dataOf(oneRes))).toMatchObject({
      intentId: created.intentId,
      status: 'PENDING',
      card: null,
      payAmountTiyin: created.payAmountTiyin,
    });
    expectNoPan(oneRes, card.pan);

    for (const path of ['/payments/intents', '/payments/intents?status=PENDING&limit=1']) {
      const listRes = await e2e.get(path, user);
      const list = MiniAppTopupIntentSchema.array().parse(dataOf(listRes));
      expect(list.map((i) => [i.intentId, i.card])).toEqual([[created.intentId, null]]);
      expectNoPan(listRes, card.pan);
    }

    // The pay link is the Mini App's way to the card: same shape as before, the site shows it.
    const link = await e2e.post(`/payments/intents/${created.intentId}/pay-link`, user);
    const { redirectUrl } = dataOf(link) as { redirectUrl: string };
    expect(redirectUrl).toMatch(new RegExp(`^${e2e.env.WEB_URL}/pay/${created.intentId}\\?`));
    const page = await e2e.pay(created.intentId, tokenOf(redirectUrl));
    expect(PayViewSchema.parse(dataOf(page)).card).toEqual({
      bank: 'HUMO',
      number: card.pan,
      holderName: 'TESTOV S.',
    });
  });

  it('web session: create, list and get still carry the full card while PENDING', async () => {
    const card = await e2e.card();
    const user = await e2e.asWeb(await e2e.newUser());
    const view = { bank: 'HUMO', number: card.pan, holderName: 'TESTOV S.' };

    const created = TopupIntentCreatedSchema.parse(dataOf(await e2e.create(user), 201));
    expect(created.card).toEqual(view);
    const one = await e2e.get(`/payments/intents/${created.intentId}`, user);
    expect(TopupIntentSchema.parse(dataOf(one)).card).toEqual(view);
    const list = await e2e.get('/payments/intents?status=PENDING', user);
    expect(
      TopupIntentSchema.array()
        .parse(dataOf(list))
        .map((i) => i.card),
    ).toEqual([view]);
  });

  it('the same intent read from both sessions of one user: Mini App null, web the card', async () => {
    const card = await e2e.card();
    const tg = await e2e.newUser();
    const web = await e2e.asWeb(tg);
    const created = MiniAppTopupIntentCreatedSchema.parse(dataOf(await e2e.create(tg), 201));
    const path = `/payments/intents/${created.intentId}`;
    expect(MiniAppTopupIntentSchema.parse(dataOf(await e2e.get(path, tg))).card).toBeNull();
    expect(TopupIntentSchema.parse(dataOf(await e2e.get(path, web))).card?.number).toBe(card.pan);
  });

  it('a forged channel hint from the client changes nothing: a Mini App bearer stays card null', async () => {
    const card = await e2e.card();
    const user = await e2e.newUser();
    const created = MiniAppTopupIntentCreatedSchema.parse(dataOf(await e2e.create(user), 201));
    const res = await e2e.send('GET', `/payments/intents/${created.intentId}`, {
      ...user.bearer,
      'x-telegram-channel': 'web',
      'x-client': 'web',
      origin: e2e.env.WEB_URL,
    });
    expect(MiniAppTopupIntentSchema.parse(dataOf(res)).card).toBeNull();
    expectNoPan(res, card.pan);
  });

  it('another user’s intent is still 404 for either session, nothing about it leaks', async () => {
    const card = await e2e.card();
    const owner = await e2e.newUser();
    const created = MiniAppTopupIntentCreatedSchema.parse(dataOf(await e2e.create(owner), 201));
    const tgIntruder = await e2e.newUser();
    const webIntruder = await e2e.asWeb(await e2e.newUser());
    for (const intruder of [tgIntruder, webIntruder]) {
      const res = await e2e.get(`/payments/intents/${created.intentId}`, intruder);
      expect(res.status).toBe(404);
      expect(res.body.error?.code).toBe('NOT_FOUND');
      expectNoPan(res, card.pan);
      expect(dataOf(await e2e.get('/payments/intents', intruder))).toEqual([]);
    }
  });
});
