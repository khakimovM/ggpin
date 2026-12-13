'use client';

import { cn } from '@repo/ui';
import type { ReactNode } from 'react';
import { useEntranceClass } from '../../lib/use-entrance';
import { TgTabBar, type TgTab } from './TgTabBar';

export interface AccountPageProps {
  variant: 'tg' | 'web';
  /** The Mini App's page title (the web screens draw their own heading next to their controls). */
  title?: string;
  /** Mini App only: the tab bar is drawn for the three root screens, and the page leaves room for it. */
  tab?: TgTab;
  children: ReactNode;
}

/**
 * The frame of the account screens. Mini App: a 640 px column inside Telegram's safe areas, with
 * the tab bar on the root screens. Web: the store's content width under the store header (the
 * header comes from the store layout).
 *
 * A screen that mounts in the browser (after the sign-in gate, or on a move between screens) brings
 * its blocks in one after another (globals.css `.gg-stagger`: 8 px up and a fade, 40 ms apart, off
 * under reduced motion); a screen the server drew is shown as it is, never transparent.
 */
export function AccountPage({ variant, title, tab, children }: AccountPageProps) {
  const stagger = useEntranceClass();
  if (variant === 'web') {
    return (
      <main
        className={cn(
          'mx-auto flex w-full max-w-[1264px] flex-1 flex-col gap-5 px-4 py-6 md:px-8 md:py-8',
          stagger,
        )}
      >
        {children}
      </main>
    );
  }
  return (
    <>
      <main
        className={cn(
          'mx-auto flex min-h-dvh w-full max-w-[640px] flex-col gap-4 bg-background px-4 pt-[max(16px,var(--tg-safe-top,0px))] text-foreground',
          tab === undefined
            ? 'pb-[max(48px,var(--tg-safe-bottom,0px))]'
            : 'pb-[calc(112px+var(--tg-safe-bottom,0px))]',
          stagger,
        )}
      >
        {title === undefined ? null : (
          <h1 className="m-0 text-[26px] leading-8 font-extrabold tracking-[-.02em]">{title}</h1>
        )}
        {children}
      </main>
      {tab === undefined ? null : <TgTabBar active={tab} />}
    </>
  );
}
