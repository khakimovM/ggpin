// The Motion features the app's `m` components need, loaded in their own chunk by MotionProvider's
// LazyMotion (D-88 M3), so the first paint does not wait for them. domMax, not the smaller
// domAnimation: the Sheet's swipe-to-close needs drag, and the Tabs / SegmentedControl indicator
// moves by layoutId, a layout animation.
import { domMax } from 'motion/react';

export const motionFeatures = domMax;
