import { render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SmoothAnchors } from '../SmoothAnchors';

function mockReduced(reduced: boolean) {
  window.matchMedia = ((query: string) => ({
    matches: reduced && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/uz');
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
    callback(0);
    return 1;
  });
  document.body.innerHTML =
    '<a id="nav" href="/uz#faq">FAQ</a><a id="away" href="/uz/faq">page</a>' +
    '<section id="faq" style="scroll-margin-top: 72px">faq</section>';
  vi.spyOn(document.getElementById('faq') as HTMLElement, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 1200, 100, 400),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(window, 'matchMedia');
  document.body.innerHTML = '';
});

const click = (id: string) => {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 });
  document.getElementById(id)?.dispatchEvent(event);
  return event;
};

describe('SmoothAnchors', () => {
  it('takes a click on an in-page anchor: no browser jump, a smooth scroll below the header', () => {
    mockReduced(false);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    render(<SmoothAnchors />);
    const event = click('nav');
    expect(event.defaultPrevented).toBe(true);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1128, behavior: 'smooth' });
    expect(window.location.hash).toBe('#faq');
  });

  it('jumps without gliding under reduced motion', () => {
    mockReduced(true);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    render(<SmoothAnchors />);
    click('nav');
    expect(scrollTo).toHaveBeenCalledWith({ top: 1128, behavior: 'instant' });
  });

  it('leaves a link to another page to the router, and stops listening when unmounted', () => {
    mockReduced(false);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const { unmount } = render(<SmoothAnchors />);
    const away = click('away');
    expect(away.defaultPrevented).toBe(false);
    unmount();
    expect(click('nav').defaultPrevented).toBe(false);
    expect(scrollTo).not.toHaveBeenCalled();
  });
});
