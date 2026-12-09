'use client';

import { LazyMotion } from 'motion/react';
import { useEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { loadMotionFeatures } from '../lib/load-motion-features';
import { MotionReadyContext } from '../lib/motion-ready';

type Features = ComponentProps<typeof LazyMotion>['features'];

export interface MotionProviderProps {
  children: ReactNode;
  /** Tests only: a feature bundle given at once, or a loader of their own. */
  features?: Features;
}

/**
 * Motion's features for the screens that animate: the Mini App, the store, /pay and the admin
 * (D-88 M3). The marketing pages have none, so they never load the chunk. The features (animation,
 * exit, gestures, drag, layout) come in a chunk of their own after the first paint; every animated
 * element is an `m` one from motion/react-m, and `strict` throws on a `motion` element, which would
 * pull the whole bundle back into the first load.
 *
 * Until the chunk is in, and forever if it fails to load, `useMotionReady()` is false and every
 * `initial` is off, so nothing waits hidden for an animation that cannot run. Once ready,
 * <html data-motion-ready="1"> says so (set after hydration, so the server HTML never has it);
 * browser tests wait for it before they look at an animation.
 */
export function MotionProvider({ children, features }: MotionProviderProps) {
  const [ready, setReady] = useState(features !== undefined && typeof features !== 'function');
  // The chunk can arrive after the provider unmounted (a closed screen, or a torn-down test
  // environment): then nothing may be set, or React touches a window that is gone.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // LazyMotion calls this once, after mount, and installs the bundle in its own `then`, which
  // runs after this one; the timeout lets that happen before the components learn about it.
  const [load] = useState<Features>(() => {
    if (features !== undefined && typeof features !== 'function') return features;
    const source = features ?? loadMotionFeatures;
    return () =>
      source().then((bundle) => {
        setTimeout(() => {
          if (mounted.current) setReady(true);
        }, 0);
        return bundle;
      });
  });

  useEffect(() => {
    if (!ready) return;
    const root = document.documentElement;
    root.dataset.motionReady = '1';
    return () => {
      delete root.dataset.motionReady;
    };
  }, [ready]);

  return (
    <LazyMotion strict features={load}>
      <MotionReadyContext.Provider value={ready}>{children}</MotionReadyContext.Provider>
    </LazyMotion>
  );
}
