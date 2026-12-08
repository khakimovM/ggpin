'use client';

import { createContext, useContext } from 'react';

/**
 * True once a MotionProvider above has its features in. Until then (still loading, the chunk
 * failed, or no provider at all, as on the marketing pages) an `m` element has nothing to animate
 * with and would stay frozen in its `initial` state, invisible if that state is opacity 0. So
 * every `initial` here is `ready ? from : false`: before the features, content renders where its
 * animation would end. An element that mounted early and gets the features later only animates
 * from where it is to where it already is, which changes nothing.
 */
export const MotionReadyContext = createContext(false);

export function useMotionReady(): boolean {
  return useContext(MotionReadyContext);
}
