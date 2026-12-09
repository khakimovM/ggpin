import type { OrderDetail, OrderStatus } from '@repo/shared';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import { Profiler } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createFakeWebApp,
  installWebApp,
  type FakeWebApp,
} from '../../../telegram/__tests__/fake-webapp';
import { renderApp } from '../../auth/__tests__/test-utils';
import { OrderScreen } from '../OrderScreen';
import { useDeliveredHaptic } from '../use-delivered-haptic';

// The order fades in over the skeleton (FadeIn, 140 ms): it is visible once the fade has run.
const shown = async (found: Promise<HTMLElement>) => {
  const element = await found;
  await waitFor(() => expect(element).toBeVisible());
};

const getOrder = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api/orders', () => ({ getOrder }));

const order = (status: OrderStatus, id = 'o1'): OrderDetail => ({
  id,
  number: 1042,
  status,
  productId: 'p1',
  productSlug: 'telegram-stars',
  productName: 'Telegram Stars',
  skuId: null,
  quantity: 500,
  recipient: { displayName: 'Dilnoza K.', fields: { username: 'dilnoza_k' } },
  priceTiyin: '11000000',
  discountTiyin: '0',
  totalTiyin: '11000000',
  currency: 'UZS',
  createdAt: '2026-11-08T10:02:00.000Z',
  deliveredAt: status === 'DELIVERED' ? '2026-11-08T10:03:00.000Z' : null,
  timeline: [{ status: 'PAID', at: '2026-11-08T10:02:00.000Z' }],
  voucher: null,
});

let app: FakeWebApp;
let uninstall: (() => void) | undefined;
const successes = () =>
  vi
    .mocked(app.HapticFeedback.notificationOccurred)
    .mock.calls.filter(([kind]) => kind === 'success').length;

beforeEach(() => {
  getOrder.mockReset();
  window.sessionStorage.clear();
  app = createFakeWebApp();
  uninstall = installWebApp(app);
});

afterEach(() => {
  uninstall?.();
  uninstall = undefined;
});

// A server answer that arrived after the hook mounted, unless the test says otherwise.
const LATER = () => Date.now() + 60_000;
interface Props {
  value: OrderDetail | undefined;
  placeholder?: boolean;
  updatedAt?: number;
}
const watch = (first: OrderDetail | undefined) =>
  renderHook<void, Props>(
    ({ value, placeholder = false, updatedAt = LATER() }: Props) =>
      useDeliveredHaptic({
        data: value,
        isPlaceholderData: placeholder,
        readUpdatedAt: () => updatedAt,
      }),
    { initialProps: { value: first } },
  );

describe('useDeliveredHaptic', () => {
  it('plays success once when the watched order turns DELIVERED', () => {
    const view = watch(undefined);
    view.rerender({ value: order('PAID') });
    view.rerender({ value: order('PROCESSING') });
    expect(successes()).toBe(0);
    view.rerender({ value: order('DELIVERED') });
    expect(successes()).toBe(1);
    // Later polls of the same delivered order stay silent.
    view.rerender({ value: { ...order('DELIVERED'), number: 1042 } });
    expect(successes()).toBe(1);
    expect(window.sessionStorage.getItem('ggpin:haptic:o1')).toBe('1');
  });

  it('a reload (the first status seen is already DELIVERED) does not play it', () => {
    watch(order('DELIVERED'));
    expect(successes()).toBe(0);
    expect(window.sessionStorage.getItem('ggpin:haptic:o1')).toBeNull();
  });

  it('once per order: a second screen watching the same transition in this tab stays silent', () => {
    const first = watch(order('PROCESSING'));
    first.rerender({ value: order('DELIVERED') });
    first.unmount();
    const second = watch(order('PROCESSING'));
    second.rerender({ value: order('DELIVERED') });
    expect(successes()).toBe(1);
  });

  it('a failed or cancelled order never plays success', () => {
    const view = watch(order('PROCESSING'));
    view.rerender({ value: order('FAILED') });
    view.rerender({ value: order('REFUNDED') });
    expect(successes()).toBe(0);
  });

  it('placeholder data is never a delivery', () => {
    const view = watch(order('PROCESSING'));
    view.rerender({ value: order('DELIVERED'), placeholder: true });
    expect(successes()).toBe(0);
  });

  it('data from before this screen mounted (the cache) is never a delivery', () => {
    const view = watch(order('PROCESSING'));
    view.rerender({ value: order('DELIVERED'), updatedAt: Date.now() - 60_000 });
    expect(successes()).toBe(0);
  });

  it('switching to another order is not a transition', () => {
    const view = watch(order('PROCESSING', 'o1'));
    view.rerender({ value: order('DELIVERED', 'o2') });
    expect(successes()).toBe(0);
  });

  it('outside Telegram does nothing, not even the storage flag', () => {
    uninstall?.();
    uninstall = undefined;
    const view = watch(order('PROCESSING'));
    view.rerender({ value: order('DELIVERED') });
    expect(window.sessionStorage.length).toBe(0);
  });
});

describe('OrderScreen', () => {
  it('a poll that brings DELIVERED plays the haptic; the reload of that order does not', async () => {
    getOrder.mockResolvedValue(order('PROCESSING'));
    const view = renderApp(<OrderScreen variant="tg" id="o1" />);
    await shown(screen.findByRole('heading', { level: 1, name: 'Bajarilmoqda' }));
    getOrder.mockResolvedValue(order('DELIVERED'));
    await act(() => view.client.refetchQueries());
    await shown(screen.findByRole('heading', { level: 1, name: /Yetkazildi!/ }));
    expect(successes()).toBe(1);
    view.unmount();

    // Reload: a fresh screen whose first answer is DELIVERED. The tab's flag is cleared too, so
    // only the rule "the first status seen is never a change" keeps it silent.
    window.sessionStorage.clear();
    const again = renderApp(<OrderScreen variant="tg" id="o1" />);
    await shown(screen.findByRole('heading', { level: 1, name: /Yetkazildi!/ }));
    expect(successes()).toBe(1);
    again.unmount();
  });

  it('a poll that brings the same order does not re-render the screen', async () => {
    getOrder.mockResolvedValue(order('PROCESSING'));
    let renders = 0;
    const view = renderApp(
      <Profiler id="order" onRender={() => (renders += 1)}>
        <OrderScreen variant="tg" id="o1" />
      </Profiler>,
    );
    await shown(screen.findByRole('heading', { level: 1, name: 'Bajarilmoqda' }));
    const before = renders;
    // The same answer again (a new dataUpdatedAt, the same data): nothing on screen changes.
    for (let poll = 0; poll < 3; poll += 1) {
      // A few ms apart, so every answer carries a later dataUpdatedAt than the one before.
      await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
      await act(() => view.client.refetchQueries());
    }
    expect(getOrder.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(renders).toBe(before);
    view.unmount();
  });
});
