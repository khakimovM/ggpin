'use client';

import { createContext } from 'react';

/**
 * Where FixedLayer puts a pinned bar inside a PageTransition: a box right after the moving page
 * (so the bar is not inside a transformed ancestor) and before whatever follows the page, such as
 * the store footer, so the reading and Tab order stay "page → bar → footer".
 *  - undefined: no PageTransition around (FixedLayer falls back to <body>);
 *  - null: a PageTransition whose slot is not mounted yet (FixedLayer waits one commit);
 *  - an element: the slot.
 */
export const FixedSlotContext = createContext<HTMLElement | null | undefined>(undefined);
