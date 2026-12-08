import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import { IntlProvider } from 'use-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PricePreview } from '../../features/catalog/PricePreview';
import { ApiError } from '../api/errors';
import { ADMIN_LOCALE, ADMIN_TIME_ZONE, messages } from '../i18n';
import { makeQueryClient, shouldRetry } from '../query-client';

const api = vi.hoisted(() => ({ getPricePreview: vi.fn() }));
vi.mock('../api/reads', async (original) => ({
  ...(await original<typeof import('../api/reads')>()),
  getPricePreview: api.getPricePreview,
}));

beforeEach(() => {
  api.getPricePreview.mockReset();
});

describe('shouldRetry', () => {
  it('retries no answer and 5xx up to the limit', () => {
    expect(shouldRetry(0, new ApiError({ status: 0, code: 'NETWORK' }))).toBe(true);
    expect(shouldRetry(1, new ApiError({ status: 503, code: 'INTERNAL_ERROR' }))).toBe(true);
    expect(shouldRetry(2, new ApiError({ status: 503, code: 'INTERNAL_ERROR' }))).toBe(false);
    expect(shouldRetry(0, new TypeError('fetch failed'))).toBe(true);
  });

  it('never retries a refusal (404) or a final 503 PRICE_UNAVAILABLE', () => {
    expect(shouldRetry(0, new ApiError({ status: 404, code: 'NOT_FOUND' }))).toBe(false);
    expect(shouldRetry(0, new ApiError({ status: 503, code: 'PRICE_UNAVAILABLE' }))).toBe(false);
  });
});

describe('price preview with the app query client', () => {
  it('503 PRICE_UNAVAILABLE: asked once, the notice shows at once', async () => {
    api.getPricePreview.mockRejectedValue(new ApiError({ status: 503, code: 'PRICE_UNAVAILABLE' }));
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <IntlProvider locale={ADMIN_LOCALE} messages={messages} timeZone={ADMIN_TIME_ZONE}>
          <PricePreview productId="mkprod000001" skuId="mksku000002" />
        </IntlProvider>
      </QueryClientProvider>,
    );
    // With retries the notice would come only after the 1 s + 2 s back-off.
    expect(
      await screen.findByText(/Narxni hisoblab bo‘lmadi/, undefined, { timeout: 900 }),
    ).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await waitFor(() => expect(api.getPricePreview).toHaveBeenCalledTimes(1));
  });
});
