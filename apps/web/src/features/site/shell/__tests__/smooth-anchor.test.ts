import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { anchorScrollTop, anchorTargetOf, scrollToAnchor } from '../smooth-anchor';

function section(id: string, top: number, margin = '72px'): HTMLElement {
  const node = document.createElement('section');
  node.id = id;
  node.style.scrollMarginTop = margin;
  vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, top, 100, 400));
  document.body.append(node);
  return node;
}

function link(href: string, attrs: Record<string, string> = {}): HTMLAnchorElement {
  const node = document.createElement('a');
  node.href = href;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  node.innerHTML = '<span>label</span>';
  document.body.append(node);
  return node;
}

/** A click as the window's capture listener sees it, on the link's inner span. */
function clickOn(node: HTMLElement, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  const inner = node.querySelector('span') ?? node;
  Object.defineProperty(event, 'target', { value: inner });
  return event;
}

beforeEach(() => {
  window.history.replaceState(null, '', '/uz');
});

afterEach(() => {
  vi.restoreAllMocks();
  document.body.innerHTML = '';
});

describe('anchorTargetOf', () => {
  it('takes a plain click on a link to a section of this page', () => {
    const faq = section('faq', 900);
    expect(anchorTargetOf(clickOn(link('/uz#faq')))).toBe(faq);
  });

  it('leaves modified, secondary and already handled clicks to the browser', () => {
    section('faq', 900);
    const a = link('/uz#faq');
    expect(anchorTargetOf(clickOn(a, { metaKey: true }))).toBeNull();
    expect(anchorTargetOf(clickOn(a, { ctrlKey: true }))).toBeNull();
    expect(anchorTargetOf(clickOn(a, { shiftKey: true }))).toBeNull();
    expect(anchorTargetOf(clickOn(a, { button: 1 }))).toBeNull();
    const handled = clickOn(a);
    handled.preventDefault();
    expect(anchorTargetOf(handled)).toBeNull();
  });

  it('leaves links to another page, another tab, a download or a missing id alone', () => {
    section('faq', 900);
    expect(anchorTargetOf(clickOn(link('/ru#faq')))).toBeNull();
    expect(anchorTargetOf(clickOn(link('/uz?x=1#faq')))).toBeNull();
    expect(anchorTargetOf(clickOn(link('https://example.org/uz#faq')))).toBeNull();
    expect(anchorTargetOf(clickOn(link('/uz#faq', { target: '_blank' })))).toBeNull();
    expect(anchorTargetOf(clickOn(link('/uz#faq', { download: '' })))).toBeNull();
    expect(anchorTargetOf(clickOn(link('/uz#nowhere')))).toBeNull();
    expect(anchorTargetOf(clickOn(link('/uz#')))).toBeNull();
    expect(anchorTargetOf(clickOn(link('/uz')))).toBeNull();
  });
});

describe('anchorScrollTop', () => {
  it('stops the section right below the sticky header (its scroll-margin-top)', () => {
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(200);
    expect(anchorScrollTop(section('faq', 900, '72px'))).toBe(200 + 900 - 72);
  });

  it('never asks for a negative scroll, and reads a missing margin as 0', () => {
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
    expect(anchorScrollTop(section('top', 20, '72px'))).toBe(0);
    expect(anchorScrollTop(section('plain', 300, ''))).toBe(300);
  });
});

describe('scrollToAnchor', () => {
  it('glides there, writes the hash as a new entry without a jump, and moves the focus', () => {
    vi.spyOn(window, 'scrollY', 'get').mockReturnValue(0);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const push = vi.spyOn(window.history, 'pushState');
    const target = section('how-it-works', 1000, '64px');

    scrollToAnchor(target, false);

    expect(scrollTo).toHaveBeenCalledWith({ top: 936, behavior: 'smooth' });
    expect(push).toHaveBeenCalledWith(null, '', '#how-it-works');
    expect(window.location.hash).toBe('#how-it-works');
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute('tabindex')).toBe('-1');
    target.blur();
    expect(target.hasAttribute('tabindex')).toBe(false);
  });

  it('jumps at once under reduced motion, and adds no entry for the hash already there', () => {
    window.history.replaceState(null, '', '/uz#faq');
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
    const push = vi.spyOn(window.history, 'pushState');

    scrollToAnchor(section('faq', 500, '0px'), true);

    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'instant' }));
    expect(push).not.toHaveBeenCalled();
  });
});
