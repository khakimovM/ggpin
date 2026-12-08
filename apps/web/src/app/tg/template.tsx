'use client';

import { PageTransition } from '@repo/ui';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

/**
 * Every Mini App screen enters with the page transition (Design System «Patterns & springs»).
 * Next keys a template by its child segment only, so /tg/products/a → /tg/products/b would keep
 * it; the pathname key replays the enter there too. Search parameters are not in the pathname:
 * changing them never replays it. The first screen after the gate does not animate.
 */
export default function TgTemplate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return <PageTransition key={pathname}>{children}</PageTransition>;
}
