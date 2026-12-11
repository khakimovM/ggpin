import { act, render, screen, waitFor } from '@testing-library/react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { mockMatchMedia } from '../../../test/match-media';
import { MotionFeatures } from '../../../test/motion-features';
import { Reveal } from '../Reveal';

const item = () => screen.getByTestId('item').parentElement as HTMLElement;

const tree = (inner: ReactElement) => <MotionFeatures>{inner}</MotionFeatures>;

describe('Reveal', () => {
  it('server HTML is visible and unshifted', () => {
    const html = renderToString(
      <Reveal>
        <p>card</p>
      </Reveal>,
    );
    expect(html).not.toMatch(/opacity:\s*0[;"]/);
    expect(html).not.toContain('translateY');
  });

  it('content that is part of the server HTML is rendered with no initial while hydrating', () => {
    const ui = tree(
      <Reveal>
        <p data-testid="item">card</p>
      </Reveal>,
    );
    const container = document.createElement('div');
    document.body.append(container);
    container.innerHTML = renderToString(ui);
    let root: ReturnType<typeof hydrateRoot> | undefined;
    act(() => {
      root = hydrateRoot(container, ui);
    });
    const box = container.querySelector('[data-reveal]') as HTMLElement;
    expect(box.style.opacity).not.toBe('0');
    expect(box.style.transform).toMatch(/^(none)?$/);
    act(() => root?.unmount());
    container.remove();
  });

  it('a Reveal mounted after hydration starts from opacity 0 and 8 px down, then settles', async () => {
    render(
      <Reveal>
        <p data-testid="item">card</p>
      </Reveal>,
      { wrapper: MotionFeatures },
    );
    expect(item().style.opacity).toBe('0');
    expect(item().style.transform).toContain('translateY(8px)');
    await waitFor(() => expect(item().style.opacity).toBe('1'));
    await waitFor(() => expect(item().style.transform).toMatch(/^(none)?$/));
  });

  it('without a MotionProvider it never starts hidden', () => {
    render(
      <Reveal>
        <p data-testid="item">card</p>
      </Reveal>,
    );
    expect(item().style.opacity).not.toBe('0');
    expect(item().style.transform).toMatch(/^(none)?$/);
  });

  it('animate={false} shows the content at once even when motion is ready', () => {
    render(
      <Reveal animate={false}>
        <p data-testid="item">card</p>
      </Reveal>,
      { wrapper: MotionFeatures },
    );
    expect(item().style.opacity).not.toBe('0');
    expect(item().style.transform).toMatch(/^(none)?$/);
  });

  it('reduced motion (OS): a fade only, never a transform', async () => {
    mockMatchMedia((query) => query.includes('prefers-reduced-motion'));
    render(
      <Reveal>
        <p data-testid="item">card</p>
      </Reveal>,
      { wrapper: MotionFeatures },
    );
    expect(item().style.opacity).toBe('0');
    expect(item().style.transform).toMatch(/^(none)?$/);
    await waitFor(() => expect(item().style.opacity).toBe('1'));
    expect(item().style.transform).toMatch(/^(none)?$/);
  });

  it('reduced motion (profile switch on <html>): a fade only', () => {
    document.documentElement.dataset.reduced = 'true';
    render(
      <Reveal>
        <p data-testid="item">card</p>
      </Reveal>,
      { wrapper: MotionFeatures },
    );
    expect(item().style.opacity).toBe('0');
    expect(item().style.transform).toMatch(/^(none)?$/);
  });

  it('keeps list semantics with as="li"', () => {
    render(
      <ul>
        <Reveal as="li">
          <span data-testid="item">row</span>
        </Reveal>
      </ul>,
      { wrapper: MotionFeatures },
    );
    expect(screen.getByRole('listitem')).toBe(item());
  });
});
