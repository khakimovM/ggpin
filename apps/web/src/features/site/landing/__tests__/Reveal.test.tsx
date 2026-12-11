import { act, render, screen, waitFor } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Reveal } from '../Reveal';

type Callback = (entries: { isIntersecting: boolean }[]) => void;

const observers: {
  callback: Callback;
  observe: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
}[] = [];

class FakeObserver {
  observe = vi.fn();
  disconnect = vi.fn();
  constructor(callback: Callback) {
    observers.push({ callback, observe: this.observe, disconnect: this.disconnect });
  }
}

function placeBlock(top: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top,
    bottom: top + 100,
    left: 0,
    right: 100,
    width: 100,
    height: 100,
    x: 0,
    y: top,
    toJSON: () => ({}),
  });
}

const block = () => screen.getByTestId('block').parentElement as HTMLElement;

function mockReduced() {
  window.matchMedia = ((query: string) => ({
    matches: query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  observers.length = 0;
  vi.stubGlobal('IntersectionObserver', FakeObserver);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.documentElement.removeAttribute('data-reduced');
  Reflect.deleteProperty(window, 'matchMedia');
});

describe('landing Reveal', () => {
  it('server HTML shows the content, never transparent or shifted', () => {
    const html = renderToString(
      <Reveal>
        <p>block</p>
      </Reveal>,
    );
    expect(html).toContain('block');
    expect(html).not.toMatch(/opacity:\s*0[;"]/);
    expect(html).not.toContain('translateY');
  });

  it('hydrates as it was rendered, then a block below the fold is hidden', async () => {
    placeBlock(window.innerHeight + 500);
    const ui = (
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>
    );
    const container = document.createElement('div');
    document.body.append(container);
    container.innerHTML = renderToString(ui);
    expect((container.firstElementChild as HTMLElement).style.opacity).not.toBe('0');
    let root: ReturnType<typeof hydrateRoot> | undefined;
    act(() => {
      root = hydrateRoot(container, ui);
    });
    const box = container.firstElementChild as HTMLElement;
    await waitFor(() => expect(box.style.opacity).toBe('0'));
    expect(box.style.transform).toContain('translateY(24px)');
    expect(observers).toHaveLength(1);
    act(() => root?.unmount());
    container.remove();
  });

  it('a block below the fold is revealed when it intersects, and the observer is released', async () => {
    placeBlock(window.innerHeight + 500);
    render(
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>,
    );
    await waitFor(() => expect(block().style.opacity).toBe('0'));
    act(() => observers[0]?.callback([{ isIntersecting: false }]));
    expect(block().style.opacity).toBe('0');
    act(() => observers[0]?.callback([{ isIntersecting: true }]));
    await waitFor(() => expect(block().style.opacity).toBe('1'), { timeout: 3000 });
    await waitFor(() => expect(block().style.transform).toMatch(/^(none)?$/), { timeout: 3000 });
    expect(observers[0]?.disconnect).toHaveBeenCalled();
  });

  it('a block above the fold is never hidden and watches nothing', () => {
    placeBlock(100);
    render(
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>,
    );
    expect(block().style.opacity).not.toBe('0');
    expect(block().style.transform).toMatch(/^(none)?$/);
    expect(observers).toHaveLength(0);
  });

  it('a block scrolled past (negative top) is never hidden', () => {
    placeBlock(-800);
    render(
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>,
    );
    expect(block().style.opacity).not.toBe('0');
    expect(observers).toHaveLength(0);
  });

  it('OS reduced motion: below the fold and still never hidden', () => {
    mockReduced();
    placeBlock(window.innerHeight + 500);
    render(
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>,
    );
    expect(block().style.opacity).not.toBe('0');
    expect(observers).toHaveLength(0);
  });

  it('profile reduced-motion switch: never hidden', () => {
    document.documentElement.dataset.reduced = 'true';
    placeBlock(window.innerHeight + 500);
    render(
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>,
    );
    expect(block().style.opacity).not.toBe('0');
    expect(observers).toHaveLength(0);
  });

  it('without IntersectionObserver the content stays visible', () => {
    vi.stubGlobal('IntersectionObserver', undefined);
    placeBlock(window.innerHeight + 500);
    render(
      <Reveal>
        <p data-testid="block">block</p>
      </Reveal>,
    );
    expect(block().style.opacity).not.toBe('0');
  });
});
