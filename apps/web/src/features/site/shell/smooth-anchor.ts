// In-page anchors of the marketing pages (the header's "Mahsulotlar", "Qanday ishlaydi", "Savollar"
// on the landing): instead of the browser's jump, the page glides to the section and stops with
// the section's heading below the sticky header. Plain DOM, so it is unit-tested without React.

/**
 * The section a click on this link should glide to, or null when the click is not ours to take: a
 * modified or non-primary click, a link to another tab or a download, another page (or the same
 * path with another query), no hash, or no element with that id on this page. Those keep the
 * browser's (and next/link's) own behaviour.
 */
export function anchorTargetOf(event: MouseEvent, doc: Document = document): HTMLElement | null {
  if (event.defaultPrevented || event.button !== 0) return null;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
  if (!(link instanceof HTMLAnchorElement)) return null;
  if ((link.target !== '' && link.target !== '_self') || link.hasAttribute('download')) return null;
  const url = new URL(link.href, doc.baseURI);
  const here = doc.location;
  if (url.origin !== here.origin || url.pathname !== here.pathname) return null;
  if (url.search !== here.search || url.hash.length < 2) return null;
  let id: string;
  try {
    id = decodeURIComponent(url.hash.slice(1));
  } catch {
    return null;
  }
  return doc.getElementById(id);
}

/**
 * Where the window must scroll so that `target` sits right below the sticky header: the section's
 * own `scroll-margin-top` (LANDING_ANCHOR sets it to the header's height) is the offset, the same
 * one the browser uses for a plain jump or a page loaded with the hash.
 */
export function anchorScrollTop(target: HTMLElement, win: Window = window): number {
  const margin = Number.parseFloat(win.getComputedStyle(target).scrollMarginTop);
  const top =
    target.getBoundingClientRect().top + win.scrollY - (Number.isFinite(margin) ? margin : 0);
  return Math.max(0, Math.round(top));
}

/**
 * Glides (or, under reduced motion, jumps) to the section, puts its hash in the address bar
 * without a second jump (a history entry, as a plain anchor makes, so Back returns), and moves the
 * keyboard's starting point into the section, as the browser does for an anchor.
 */
export function scrollToAnchor(target: HTMLElement, reduced: boolean, win: Window = window): void {
  win.scrollTo({ top: anchorScrollTop(target, win), behavior: reduced ? 'instant' : 'smooth' });
  const hash = `#${encodeURIComponent(target.id)}`;
  if (win.location.hash !== hash) {
    // The router's own entry state is kept (next/navigation reads it back on Back).
    win.history.pushState(win.history.state, '', hash);
  }
  if (!target.hasAttribute('tabindex')) {
    target.setAttribute('tabindex', '-1');
    target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
  }
  target.focus({ preventScroll: true });
}
