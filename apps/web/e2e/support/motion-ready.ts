import { expect, type Page } from '@playwright/test';

/**
 * Waits until Motion's features are in (MotionProvider sets <html data-motion-ready="1">). Before
 * that a screen mounts without its enter animation, by design (nothing waits hidden), so a test
 * that watches an animation must not navigate earlier: a slow chunk would make it see none.
 */
export async function motionReady(page: Page) {
  await expect(page.locator('html')).toHaveAttribute('data-motion-ready', '1');
}
