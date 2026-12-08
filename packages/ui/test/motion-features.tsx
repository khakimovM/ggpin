import type { ReactNode } from 'react';
import { MotionProvider } from '../src/components/MotionProvider';
import { motionFeatures } from '../src/lib/motion-features';

/**
 * What the app's MotionProvider gives its screens, with the features in at once, so a test that
 * renders an `m` element sees it animate straight away. MotionProvider's own test covers the lazy
 * load and the screens before it.
 */
export function MotionFeatures({ children }: { children: ReactNode }) {
  return <MotionProvider features={motionFeatures}>{children}</MotionProvider>;
}
