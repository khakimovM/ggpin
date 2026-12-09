import type { Page } from '@playwright/test';

// Watches the page-enter box (PageTransition, `data-page-transition`) on every animation frame and
// records each frame in which it is not at rest. Motion drives `x` from JavaScript frames, which
// document.getAnimations() does not list, so sampling the computed style is the reliable check.

export interface TransitionSample {
  path: string;
  transform: string;
  opacity: string;
}

declare global {
  interface Window {
    __transitionSamples?: TransitionSample[];
  }
}

/** Installs the sampler before any page script runs; call before `page.goto`. */
export async function installTransitionProbe(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__transitionSamples = [];
    const tick = () => {
      document.querySelectorAll('[data-page-transition]').forEach((element) => {
        const style = getComputedStyle(element);
        if (style.transform !== 'none' || style.opacity !== '1') {
          window.__transitionSamples?.push({
            path: location.pathname + location.search,
            transform: style.transform,
            opacity: style.opacity,
          });
        }
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

/** The frames recorded so far, and forgets them. */
export function takeSamples(page: Page): Promise<TransitionSample[]> {
  return page.evaluate(() => {
    const samples = window.__transitionSamples ?? [];
    window.__transitionSamples = [];
    return samples;
  });
}

/** The x of a computed `matrix(a, b, c, d, x, y)`, or 0 for `none`. */
export function translateXOf(transform: string): number {
  const match = /^matrix\(([^)]+)\)$/.exec(transform);
  if (match?.[1] === undefined) return 0;
  return Number.parseFloat(match[1].split(',')[4] ?? '0');
}
