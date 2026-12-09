import ru from '@repo/i18n/ru.json';
import uz from '@repo/i18n/uz.json';
import { MotionProvider } from '@repo/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, type RenderResult } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { domMax } from 'motion/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement, ReactNode } from 'react';
import { onTestFinished, vi } from 'vitest';

const CATALOGS = { uz, ru } as const;

export type TestLocale = keyof typeof CATALOGS;

/** A client that never retries or caches between tests: failures show up at once. */
export function testQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { retry: false } },
  });
}

export function renderApp(
  ui: ReactElement,
  {
    locale = 'uz',
    client = testQueryClient(),
    motion = true,
  }: {
    locale?: TestLocale;
    client?: QueryClient;
    /** false: no MotionProvider at all, as on a page without one or before the features load. */
    motion?: boolean;
  } = {},
): RenderResult & { client: QueryClient } {
  function Wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={CATALOGS[locale]}>
        <QueryClientProvider client={client}>
          {/* The store's and the Mini App's MotionProvider (lazily loaded there; at once here). */}
          {motion ? <MotionProvider features={domMax}>{children}</MotionProvider> : children}
        </QueryClientProvider>
      </NextIntlClientProvider>
    );
  }
  return Object.assign(render(ui, { wrapper: Wrapper }), { client });
}

/** Lets pending promises (mutations, queries) settle under real timers. */
export const settle = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Takes over the clock so a test can jump over a deadline (a quote's lifetime, a Retry-After wait)
 * instead of sleeping through it. Time still moves on its own (`shouldAdvanceTime`), so
 * Testing Library's polling keeps working; `jump` fires every timer due on the way, inside `act`,
 * and `settle` lets the promises those timers started finish. Real timers come back when the test
 * ends, so a forgotten afterEach cannot leak fake time into the next test.
 */
export function takeOverClock() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  return {
    user: () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime.bind(vi) }),
    jump: (ms: number) => {
      act(() => {
        vi.advanceTimersByTime(ms);
      });
    },
    settle: () => act(async () => {}),
  };
}
