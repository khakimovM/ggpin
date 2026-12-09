'use client';

import { PageTransition } from '@repo/ui';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

/**
 * Every web store page enters with the page transition (Design System «Patterns & springs»). It
 * sits below the store layout, so the header and footer stay still and only the page moves. Next
 * keys a template by its child segment only (/store/orders and /store/orders/1 share one), so the
 * pathname key replays the enter on every page change; search parameters (`?q=`, kept in sync by
 * use-search-url-sync) are not in the pathname and never replay it.
 */
export default function StoreTemplate({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  return (
    <PageTransition
      key={pathname}
      className="flex min-w-0 flex-1 flex-col"
      contentClassName="flex min-w-0 flex-1 flex-col"
    >
      {children}
    </PageTransition>
  );
}
