import { act, render } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RevealGroup } from '../RevealGroup';

type Callback = (entries: { isIntersecting: boolean }[]) => void;
const observers: { callback: Callback; disconnect: ReturnType<typeof vi.fn> }[] = [];

class FakeObserver {
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(callback: Callback) {
    observers.push({ callback, disconnect: this.disconnect });
  }
}

function placeAt(top: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, top, 100, 100),
  );
}

const ui = (
  <RevealGroup as="ul" className="grid" dataState="live">
    <li>one</li>
    <li>two</li>
  </RevealGroup>
);

const group = (container: HTMLElement) => container.querySelector('ul') as HTMLElement;

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-reduced');
});

describe('landing RevealGroup', () => {
  it('server HTML is the list as it is: shown, with its class and state', () => {
    const html = renderToString(ui);
    expect(html).toContain('data-reveal-group="shown"');
    expect(html).toContain('data-state="live"');
    expect(html).toContain('class="grid"');
    expect(html).toContain('<li>two</li>');
  });

  it('a group below the window waits hidden, then plays when it comes into view', () => {
    placeAt(window.innerHeight + 400);
    const { container } = render(ui);
    expect(group(container).dataset.revealGroup).toBe('hidden');
    act(() => observers[0]?.callback([{ isIntersecting: false }]));
    expect(group(container).dataset.revealGroup).toBe('hidden');
    act(() => observers[0]?.callback([{ isIntersecting: true }]));
    expect(group(container).dataset.revealGroup).toBe('in');
    expect(observers[0]?.disconnect).toHaveBeenCalled();
  });

  it('a group already on screen is left shown and watches nothing', () => {
    placeAt(120);
    const { container } = render(ui);
    expect(group(container).dataset.revealGroup).toBe('shown');
    expect(observers).toHaveLength(0);
  });

  it('reduced motion (the profile switch) keeps it shown', () => {
    document.documentElement.dataset.reduced = 'true';
    placeAt(window.innerHeight + 400);
    const { container } = render(ui);
    expect(group(container).dataset.revealGroup).toBe('shown');
  });

  it('a group waiting hidden is shown at once when reduced motion is switched on', async () => {
    placeAt(window.innerHeight + 400);
    const { container } = render(ui);
    expect(group(container).dataset.revealGroup).toBe('hidden');
    await act(async () => {
      document.documentElement.dataset.reduced = 'true';
      await Promise.resolve();
    });
    expect(group(container).dataset.revealGroup).toBe('shown');
  });
});
