import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The feature chunk never arrives (slow or stalled network): the import stays pending. A chunk that
// rejects outright is not simulated: Motion's LazyMotion leaves that rejection unhandled, which
// Vitest reports as a failed run.
vi.mock('../reveal-features', () => new Promise<never>(() => undefined));

const { Reveal } = await import('../Reveal');

class FakeObserver {
  static last: FakeObserver | undefined;
  callback: (entries: { isIntersecting: boolean }[]) => void;
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.callback = callback;
    FakeObserver.last = this;
  }
  observe = vi.fn();
  disconnect = vi.fn();
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('landing Reveal while the feature chunk is not loaded', () => {
  it('the content stays visible, before and after the block comes into view', async () => {
    vi.stubGlobal('IntersectionObserver', FakeObserver);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: window.innerHeight + 500,
    } as DOMRect);
    render(
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>,
    );
    const box = screen.getByTestId('block').parentElement as HTMLElement;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(box.style.opacity).not.toBe('0');
    act(() => FakeObserver.last?.callback([{ isIntersecting: true }]));
    expect(box.style.opacity).not.toBe('0');
    expect(screen.getByText('block')).toBeVisible();
  });
});
