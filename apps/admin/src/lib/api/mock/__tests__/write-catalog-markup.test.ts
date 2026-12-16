import {
  AdminConfirmationResponseSchema,
  AdminProductMarkupResponseSchema,
  CSRF_HEADER,
  formulaPackages,
} from '@repo/shared';
import { beforeEach, expect, it } from 'vitest';
import { pubg } from '../../../../features/catalog/__tests__/sku-price-code.kit';
import { MOCK_JOURNAL_KEY } from '../mock-journal';
import { MOCK_STATE_KEY, writeMockState } from '../mock-state';
import { createMockTransport } from '../transport';

// The mock's POST /admin/products/:id/markup answers like the API (docs/04 «Katalog»).

const BASE = 'http://localhost:5000/api/v1';
const transport = createMockTransport({
  apiBaseUrl: BASE,
  now: () => new Date('2026-12-16T09:00:00Z'),
});
const REASON = 'O‘yinlar ustamasi 10 foiz';
let keys = 0;

async function post(path: string, body: unknown) {
  keys += 1;
  const response = await transport({
    method: 'POST',
    url: `${BASE}${path}`,
    headers: {
      [CSRF_HEADER]: 'csrf',
      'content-type': 'application/json',
      'idempotency-key': `key_markup_${String(keys)}`,
    },
    body: JSON.stringify(body),
  });
  return response as {
    status: number;
    body: { data?: unknown; error?: { code: string; details?: unknown } };
  };
}

beforeEach(() => {
  window.sessionStorage.removeItem(MOCK_JOURNAL_KEY);
  window.sessionStorage.removeItem(MOCK_STATE_KEY);
  writeMockState({ signedIn: true, role: 'OWNER', writeScenario: 'ok' });
});

it('needs the code, changes the formula packages only, and refuses a stale list', async () => {
  const { product, fixed } = pubg();
  const path = `/admin/products/${product.id}/markup`;
  const packages = formulaPackages(product.skus).map(({ id, markupBps }) => ({ id, markupBps }));
  const bound = { markupBps: 1000, packages };
  const code = async (asked: object) => {
    const ask = { action: 'catalog.productMarkup', targetId: product.id, ...asked };
    const issued = await post('/admin/confirmations', ask);
    const { challengeId } = AdminConfirmationResponseSchema.parse(issued.body.data);
    return { challengeId, code: '123456' };
  };
  const bare = await post(path, { ...bound, reason: REASON });
  expect(bare.status).toBe(400);
  expect(bare.body.error?.details).toEqual({ fields: [{ path: 'otp', code: 'OTP_REQUIRED' }] });

  const saved = await post(path, { ...bound, reason: REASON, otp: await code(bound) });
  const done = AdminProductMarkupResponseSchema.parse(saved.body.data);
  expect(done).toMatchObject({ changedCount: packages.length, fixedPriceCount: 1, applied: true });
  for (const sku of done.product.skus) {
    expect(sku.markupBps).toBe(sku.id === fixed.id ? fixed.markupBps : 1000);
  }

  const stale = { markupBps: 900, packages };
  const late = await post(path, { ...stale, reason: REASON, otp: await code(stale) });
  expect(late.status).toBe(409);
  expect(late.body.error?.code).toBe('CATALOG_CHANGED');
});

it('OPERATOR: 404', async () => {
  writeMockState({ signedIn: true, role: 'OPERATOR', writeScenario: 'ok' });
  const { product, formula } = pubg();
  const refused = await post(`/admin/products/${product.id}/markup`, {
    markupBps: 1000,
    packages: [{ id: formula.id, markupBps: formula.markupBps }],
    reason: REASON,
  });
  expect(refused.status).toBe(404);
});
