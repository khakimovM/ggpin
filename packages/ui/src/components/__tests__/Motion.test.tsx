import { act, render, screen, waitFor, type RenderResult } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mockMatchMedia } from '../../../test/match-media';
import { MotionFeatures } from '../../../test/motion-features';
import { BottomActionBar } from '../BottomActionBar';
import { FadeIn } from '../FadeIn';
import { PageTransition, resetPageTransitionForTests } from '../PageTransition';

// Inside the features MotionProvider gives the animated screens.
const show = (ui: ReactElement): RenderResult => render(ui, { wrapper: MotionFeatures });

const moving = () => screen.getByTestId('page').parentElement as HTMLElement;

/** Mounts the landing page and unmounts it, so the next mount is a navigation. */
function land() {
  const first = show(
    <PageTransition>
      <p data-testid="page">landing</p>
    </PageTransition>,
  );
  first.unmount();
}

function navigate() {
  show(
    <PageTransition>
      <p data-testid="page">next</p>
    </PageTransition>,
  );
}

afterEach(() => resetPageTransitionForTests());

describe('PageTransition', () => {
  it('a page that mounts after hydration (behind the session gate) enters like a navigation', () => {
    show(
      <PageTransition>
        <p data-testid="page">landing</p>
      </PageTransition>,
    );
    expect(moving().style.opacity).toBe('0');
    expect(moving().style.transform).toContain('translateX(16px)');
  });

  it('a page that is part of the server HTML does not animate while hydrating', () => {
    const tree = (
      <MotionFeatures>
        <PageTransition>
          <p data-testid="page">landing</p>
        </PageTransition>
      </MotionFeatures>
    );
    const container = document.createElement('div');
    document.body.append(container);
    container.innerHTML = renderToString(tree);
    let root: ReturnType<typeof hydrateRoot> | undefined;
    act(() => {
      root = hydrateRoot(container, tree);
    });
    const box = container.querySelector('[data-page-transition]') as HTMLElement;
    expect(box.style.opacity).not.toBe('0');
    expect(box.style.transform).toMatch(/^(none)?$/);
    act(() => root?.unmount());
    container.remove();
  });

  it('server HTML never starts transparent or shifted (LCP)', () => {
    const html = renderToString(
      <PageTransition>
        <p>page</p>
      </PageTransition>,
    );
    expect(html).not.toMatch(/opacity:\s*0[;"]/);
    expect(html).not.toContain('translateX');
  });

  it('a later page enters from x 16 with a fade and settles at rest', async () => {
    land();
    navigate();
    expect(moving().style.opacity).toBe('0');
    expect(moving().style.transform).toContain('translateX(16px)');
    await waitFor(() => expect(moving().style.opacity).toBe('1'));
    await waitFor(() => expect(moving().style.transform).toMatch(/^(none)?$/));
  });

  it('OS reduced motion: a fade only, never a transform', async () => {
    mockMatchMedia((query) => query.includes('prefers-reduced-motion'));
    land();
    navigate();
    expect(moving().style.opacity).toBe('0');
    expect(moving().style.transform).toMatch(/^(none)?$/);
    await waitFor(() => expect(moving().style.opacity).toBe('1'));
    expect(moving().style.transform).toMatch(/^(none)?$/);
  });

  it('the profile switch (data-reduced on <html>) is honoured like the OS setting', () => {
    document.documentElement.dataset.reduced = 'true';
    land();
    navigate();
    expect(moving().style.opacity).toBe('0');
    expect(moving().style.transform).toMatch(/^(none)?$/);
  });

  it('a re-render of the same page does not replay the enter', async () => {
    land();
    const view = show(
      <PageTransition>
        <p data-testid="page">a</p>
      </PageTransition>,
    );
    await waitFor(() => expect(moving().style.opacity).toBe('1'));
    view.rerender(
      <PageTransition>
        <p data-testid="page">b</p>
      </PageTransition>,
    );
    expect(moving().style.opacity).toBe('1');
  });

  it('clips the sideways shift without becoming a scroll container', () => {
    show(
      <PageTransition className="flex">
        <p data-testid="page">page</p>
      </PageTransition>,
    );
    expect(moving().parentElement).toHaveClass('overflow-x-clip', 'flex');
  });
});

describe('FadeIn', () => {
  it('fades content in with opacity alone: no transform, size or position (no layout shift)', async () => {
    show(
      <FadeIn className="grid">
        <p data-testid="content">rows</p>
      </FadeIn>,
    );
    const box = screen.getByTestId('content').parentElement as HTMLElement;
    expect(box).toHaveClass('grid');
    expect(box.style.opacity).toBe('0');
    const animated = Array.from(box.style).filter((name) => name !== 'opacity');
    expect(animated).toEqual([]);
    await waitFor(() => expect(box.style.opacity).toBe('1'));
    expect(Array.from(box.style)).toEqual(['opacity']);
  });

  it('animate={false} (data from the cache, no skeleton before): shown at once', () => {
    show(
      <FadeIn animate={false}>
        <p data-testid="content">rows</p>
      </FadeIn>,
    );
    const box = screen.getByTestId('content').parentElement as HTMLElement;
    expect(box.style.opacity).not.toBe('0');
  });

  it('content already there while the page hydrates is shown as is', () => {
    const tree = (
      <FadeIn>
        <p>rows</p>
      </FadeIn>
    );
    const html = renderToString(tree);
    expect(html).not.toMatch(/opacity:\s*0[;"]/);
    const container = document.createElement('div');
    document.body.append(container);
    container.innerHTML = html;
    let root: ReturnType<typeof hydrateRoot> | undefined;
    act(() => {
      root = hydrateRoot(container, tree);
    });
    const box = container.firstElementChild as HTMLElement;
    expect(box.style.opacity).not.toBe('0');
    act(() => root?.unmount());
    container.remove();
  });
});

describe('FixedLayer and the pinned bar', () => {
  it('inside a PageTransition: the bar sits in the slot right after the moving page', () => {
    show(
      <PageTransition>
        <main>
          <p>page</p>
          <BottomActionBar label="To‘lash" fixed />
        </main>
      </PageTransition>,
    );
    const bar = screen.getByRole('button', { name: 'To‘lash' }).parentElement as HTMLElement;
    const slot = document.querySelector('[data-fixed-slot]');
    expect(bar.parentElement).toBe(slot);
    expect(bar.closest('[data-page-transition]')).toBeNull();
    // Reading order: the moving page, then the slot, inside the same outer box.
    expect(slot?.previousElementSibling).toHaveAttribute('data-page-transition');
    expect(bar).toHaveAttribute('data-fixed-bar');
    expect(bar).toHaveClass('fixed');
  });

  it('server HTML hydrates without a warning, then the bar moves into the slot', () => {
    const tree = (
      <PageTransition>
        <main>
          <p>page</p>
          <BottomActionBar label="To‘lash" fixed />
        </main>
      </PageTransition>
    );
    const html = renderToString(tree);
    const container = document.createElement('div');
    document.body.append(container);
    container.innerHTML = html;
    // On the server the bar is where it was declared (inside <main>), and so it hydrates there.
    expect(container.querySelector('main [data-fixed-bar]')).not.toBeNull();
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let root: ReturnType<typeof hydrateRoot> | undefined;
    try {
      act(() => {
        root = hydrateRoot(container, tree);
      });
      expect(errors).not.toHaveBeenCalled();
    } finally {
      errors.mockRestore();
    }
    const bar = container.querySelector('[data-fixed-bar]');
    expect(bar?.parentElement).toBe(container.querySelector('[data-fixed-slot]'));
    expect(bar?.closest('[data-page-transition]')).toBeNull();
    act(() => root?.unmount());
    container.remove();
  });

  it('without a PageTransition: the bar goes to the end of <body>', () => {
    const { container } = show(<BottomActionBar label="To‘lash" fixed />);
    const bar = screen.getByRole('button', { name: 'To‘lash' }).parentElement as HTMLElement;
    expect(container.contains(bar)).toBe(false);
    expect(bar.parentElement).toBe(document.body);
  });

  it('an unpinned bar stays in place with no marker', () => {
    const { container } = show(<BottomActionBar label="To‘lash" />);
    expect(container.contains(screen.getByRole('button', { name: 'To‘lash' }))).toBe(true);
    expect(container.querySelector('[data-fixed-bar]')).toBeNull();
  });
});
