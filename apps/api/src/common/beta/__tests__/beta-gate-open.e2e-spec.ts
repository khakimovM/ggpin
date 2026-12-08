import { usePaymentsE2e } from '../../../modules/payments/__tests__/payments-e2e.helpers';
import { useBetaGateE2e } from './beta-gate.e2e-helpers';

// BETA_MODE=open (public launch; also the dev/test default): no gate, an empty allowlist is fine.
describe('closed beta gate (e2e, BETA_MODE=open)', () => {
  const e2e = usePaymentsE2e({ env: { BETA_MODE: 'open', BETA_ALLOWLIST_TELEGRAM_IDS: '' } });

  describe('money entry points', () => {
    const beta = useBetaGateE2e(e2e);

    it('any user buys and tops up', async () => {
      await e2e.card();
      const user = await beta.user();
      const quoteId = await beta.fundedQuote(user.id);
      const order = await beta.order(user, { quoteId });
      const intent = await e2e.create(user);
      expect([order.status, intent.status]).toEqual([201, 201]);
    });
  });
});
