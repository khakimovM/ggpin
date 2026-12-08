import { nextTestTelegramId } from '../../../config/__tests__/test-telegram-id';
import {
  createBody,
  newKey,
  usePaymentsE2e,
} from '../../../modules/payments/__tests__/payments-e2e.helpers';
import { NOTHING_WRITTEN, useBetaGateE2e } from './beta-gate.e2e-helpers';

// Closed beta (D-73 (12)): only allowlisted Telegram ids may create orders and top-up intents.
// Two ids are reserved before the app boots so they can be on its allowlist.
const ALLOWED_A = BigInt(nextTestTelegramId());
const ALLOWED_B = BigInt(nextTestTelegramId());
const ALLOWED_C = BigInt(nextTestTelegramId());

describe('closed beta gate (e2e, BETA_MODE=closed)', () => {
  const e2e = usePaymentsE2e({
    env: {
      BETA_MODE: 'closed',
      BETA_ALLOWLIST_TELEGRAM_IDS: `${ALLOWED_A}, ${ALLOWED_B},${ALLOWED_C}`,
    },
  });

  describe('money entry points', () => {
    const beta = useBetaGateE2e(e2e);

    it('an allowlisted user buys: POST /orders 201', async () => {
      const user = await beta.user(ALLOWED_A);
      const quoteId = await beta.fundedQuote(user.id);
      const res = await beta.order(user, { quoteId });
      expect([res.status, res.body.success]).toEqual([201, true]);
      expect((await beta.writes(user.id)).orders).toBe(1);
    });

    it('an allowlisted user tops up: POST /payments/intents 201', async () => {
      await e2e.card();
      const user = await beta.user(ALLOWED_B);
      const res = await e2e.create(user);
      expect([res.status, res.body.success]).toEqual([201, true]);
    });

    it('anyone else: POST /orders 403 BETA_CLOSED, no order, no debit, quote unused, no rate hit', async () => {
      const user = await beta.user();
      const quoteId = await beta.fundedQuote(user.id);
      const res = await beta.order(user, { quoteId });
      expect([res.status, res.body.error?.code]).toEqual([403, 'BETA_CLOSED']);
      // The wire message is the i18n key the web and the Mini App translate (docs/04).
      expect(JSON.stringify(res.body)).toContain('errors.BETA_CLOSED');
      expect(await beta.writes(user.id)).toEqual(NOTHING_WRITTEN);
      const quote = await e2e.db().quote.findUniqueOrThrow({ where: { id: quoteId } });
      expect(quote.usedAt).toBeNull();
    });

    it('anyone else: POST /payments/intents 403 BETA_CLOSED, no intent, no rate hit', async () => {
      await e2e.card();
      const user = await beta.user();
      const res = await e2e.create(user);
      expect([res.status, res.body.error?.code]).toEqual([403, 'BETA_CLOSED']);
      expect(await beta.writes(user.id)).toEqual(NOTHING_WRITTEN);
    });

    it('the gate answers before validation: a bad body or a missing key is still 403', async () => {
      const user = await beta.user();
      const noKey = await beta.order(user, { quoteId: 42 }, null);
      const badIntent = await e2e.send(
        'POST',
        '/payments/intents',
        { ...user.bearer, 'idempotency-key': 'x' },
        { amountTiyin: -1 },
      );
      expect([noKey.status, noKey.body.error?.code]).toEqual([403, 'BETA_CLOSED']);
      expect([badIntent.status, badIntent.body.error?.code]).toEqual([403, 'BETA_CLOSED']);
      expect(await beta.writes(user.id)).toEqual(NOTHING_WRITTEN);
    });

    it('a refused caller does not spend the top-up rate budget (6 tries, never a 429)', async () => {
      const user = await beta.user();
      for (let i = 0; i < 6; i += 1) {
        const res = await e2e.create(user, createBody(), newKey());
        expect(res.body.error?.code).toBe('BETA_CLOSED');
      }
      expect(await beta.writes(user.id)).toEqual(NOTHING_WRITTEN);
    });

    it('the web cookie session is gated too (after the CSRF check)', async () => {
      await e2e.card();
      const user = await e2e.asWeb(await beta.user());
      const res = await e2e.create(user);
      expect([res.status, res.body.error?.code]).toEqual([403, 'BETA_CLOSED']);
    });

    it('a web cookie POST without the CSRF header is 404 NOT_FOUND (CSRF runs first), not BETA_CLOSED', async () => {
      const user = await e2e.asWeb(await beta.user());
      const { 'x-csrf-token': _csrf, ...noCsrf } = user.bearer;
      const res = await e2e.send(
        'POST',
        '/payments/intents',
        { ...noCsrf, 'idempotency-key': newKey() },
        createBody(),
      );
      expect([res.status, res.body.error?.code]).toEqual([404, 'NOT_FOUND']);
      expect(await beta.writes(user.id)).toEqual(NOTHING_WRITTEN);
    });

    it('pay-link is gated (403, token kept) while cancel stays open for a user taken off the list', async () => {
      await e2e.card();
      const user = await beta.user(ALLOWED_C);
      const created = await e2e.create(user);
      expect(created.status).toBe(201);
      const intent = await e2e.db().paymentIntent.findFirstOrThrow({
        where: { userId: user.id, provider: 'P2P_CARD' },
      });
      // Off the allowlist: the same account now has another Telegram id.
      await e2e.db().user.update({
        where: { id: user.id },
        data: { telegramId: BigInt(nextTestTelegramId()) },
      });
      const link = await e2e.post(`/payments/intents/${intent.id}/pay-link`, user);
      expect([link.status, link.body.error?.code]).toEqual([403, 'BETA_CLOSED']);
      const after = await e2e.db().paymentIntent.findUniqueOrThrow({ where: { id: intent.id } });
      expect(after.payTokenHash).toBe(intent.payTokenHash);
      const cancel = await e2e.post(`/payments/intents/${intent.id}/cancel`, user);
      expect(cancel.status).toBe(200);
    });

    it('stays open: catalog, own reads, session and no-session answers keep their codes', async () => {
      const user = await beta.user();
      const categories = await e2e.get('/catalog/categories?locale=uz', null);
      const me = await e2e.get('/me', user);
      const intents = await e2e.get('/payments/intents', user);
      const anonymous = await e2e.send('POST', '/orders', {}, { quoteId: 'x' });
      expect(categories.status).toBe(200);
      expect(me.status).toBe(200);
      expect(intents.status).toBe(200);
      expect([anonymous.status, anonymous.body.error?.code]).toEqual([401, 'UNAUTHORIZED']);
    });
  });
});
