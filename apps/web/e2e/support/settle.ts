import type { Page } from '@playwright/test';

/**
 * Fonts loaded and every finite animation finished (entrance, slide, pop); the loops (pulse,
 * gradient drift, the floating cards) are left running. A contrast check or a screenshot must not
 * read a frame in which a card is half transparent, and there is no fixed sleep. A finite animation
 * that never ends must not hang a run: after 3 s the wait gives up.
 *
 * Motion (motion/react) may drive a value from JavaScript frames instead of a Web Animation, and
 * those never show up in document.getAnimations(): the page enter (PageTransition, `x`) does. So
 * the boxes it moves (`data-page-transition`, `data-fade-in`) are also waited for until they are
 * fully opaque and untransformed; if they are not within 3 s, the wait fails.
 */
export async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = document
      .getAnimations()
      .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity);
    await Promise.race([
      Promise.all(finite.map((animation) => animation.finished.catch(() => undefined))),
      new Promise((resolve) => setTimeout(resolve, 3000)),
    ]);
    const atRest = () =>
      Array.from(document.querySelectorAll('[data-page-transition], [data-fade-in]')).every(
        (element) => {
          const style = getComputedStyle(element);
          return style.opacity === '1' && style.transform === 'none';
        },
      );
    // The page enter is 220 ms and a fade 140 ms: 3 s without rest means something is stuck.
    const deadline = Date.now() + 3000;
    while (!atRest()) {
      if (Date.now() > deadline) throw new Error('settle: a page or fade box never came to rest');
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}
