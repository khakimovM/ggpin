import type { motionFeatures } from './motion-features';

export type MotionFeatureBundle = typeof motionFeatures;

const importFeatures = (): Promise<MotionFeatureBundle> =>
  import('./motion-features').then((module) => module.motionFeatures);

/**
 * The lazy load of Motion's features for MotionProvider. A chunk that cannot be fetched (offline,
 * a deploy that removed it) is not an error for the visitor: the screens stay as they are, shown
 * and without animation (MotionProvider stays not ready). So the failure is caught, reported once
 * as a warning without the error object (it may carry URLs), and the promise then never settles:
 * LazyMotion has no rejection handler, and resolving with nothing would crash it.
 */
export function loadMotionFeatures(
  load: () => Promise<MotionFeatureBundle> = importFeatures,
): Promise<MotionFeatureBundle> {
  return load().catch(() => {
    console.warn('Motion features failed to load; animations are off for this visit.');
    return new Promise<MotionFeatureBundle>(() => undefined);
  });
}
