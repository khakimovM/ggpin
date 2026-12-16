import { AdminConfirmationResponseSchema, AdminSkuResponseSchema, CSRF_HEADER } from '@repo/shared';
import { beforeEach, expect, it } from 'vitest';
import { pubg } from '../../../../features/catalog/__tests__/sku-price-code.kit';
import { productDetailFixture } from '../fixtures-catalog';
import { MOCK_JOURNAL_KEY } from '../mock-journal';
import { MOCK_STATE_KEY, writeMockState } from '../mock-state';
import { createMockTransport } from '../transport';

// D-109: the mock's PATCH /admin/skus/:id asks for the code where the API does.

const BASE = 'http://localhost:5000/api/v1';
const transport = createMockTransport({
  apiBaseUrl: BASE,
  now: () => new Date('2026-12-16T09:00:00Z'),
});
let keys = 0;

async function send(method: 'POST' | 'PATCH', path: string, body: unknown) {
  keys += 1;
  const response = await transport({
    method,
    url: `${BASE}${path}`,
    headers: {
      [CSRF_HEADER]: 'csrf',
      'content-type': 'application/json',
      'idempotency-key': `key_sku_code_${String(keys)}`,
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

it('a formula package with a supplier SKU: another size or SKU without a code is OTP_REQUIRED', async () => {
  const { formula } = pubg();
  const path = `/admin/skus/${formula.id}`;
  for (const next of [{ quantity: 8100 }, { supplierSku: 'S-9' }, { supplierSku: null }]) {
    const refused = await send('PATCH', path, next);
    expect(refused.status).toBe(400);
    expect(refused.body.error?.details).toEqual({
      fields: [{ path: 'otp', code: 'OTP_REQUIRED' }],
    });
    const asked = { action: 'catalog.skuUpdate', targetId: formula.id, ...next };
    const issued = await send('POST', '/admin/confirmations', asked);
    const { challengeId } = AdminConfirmationResponseSchema.parse(issued.body.data);
    const otp = { challengeId, code: '123456' };
    const saved = await send('PATCH', path, { ...next, otp });
    expect(AdminSkuResponseSchema.parse(saved.body.data).sku).toMatchObject(next);
    window.sessionStorage.removeItem(MOCK_JOURNAL_KEY);
  }
  expect((await send('PATCH', path, { labelUz: 'Yangi nom' })).status).toBe(200);
});

it('a package with neither a fixed price nor a supplier SKU: a new size needs no code', async () => {
  const stars = productDetailFixture('mkprod000001')?.skus[0];
  expect(stars).toMatchObject({ fixedPriceTiyin: null, supplierSku: null });
  const saved = await send('PATCH', `/admin/skus/${stars?.id ?? ''}`, { quantity: 77 });
  expect(AdminSkuResponseSchema.parse(saved.body.data).sku.quantity).toBe(77);
});
