'use client';

import { DURATION, EASE, FixedLayer, Icon, cn } from '@repo/ui';
import { CircleUser, History, House, type LucideIcon } from 'lucide-react';
import * as m from 'motion/react-m';
import { useTranslations } from 'next-intl';
import Link from 'next/link';

export type TgTab = 'home' | 'history' | 'profile';

const TABS: readonly { id: TgTab; href: string; icon: LucideIcon }[] = [
  { id: 'home', href: '/tg', icon: House },
  { id: 'history', href: '/tg/history', icon: History },
  { id: 'profile', href: '/tg/profile', icon: CircleUser },
];

// One id for the whole Mini App: each tab screen mounts its own bar, and the pill of the new bar
// takes over from the pill of the old one, so it glides from the old tab to the new one. Under
// reduced motion ThemeProvider's MotionConfig turns the layout animation off and it simply swaps;
// before Motion's features load it sits in place.
const PILL_ID = 'tg-tab-bar-pill';

/**
 * The bottom navigation of the Mini App (Account.dc.html `nav`): home, history, profile. The three
 * are the roots of the app, so moving between them replaces the entry instead of stacking one
 * (the native BackButton is hidden on all three and Telegram shows "Close").
 *
 * The active pill covers the whole tab (icon and label), the owner's change of 2026-12-14; the
 * design draws it behind the icon only.
 */
export function TgTabBar({ active }: { active: TgTab }) {
  const t = useTranslations('account.nav');
  // A FixedLayer: the bar stays pinned and still while the page above it enters (PageTransition).
  return (
    <FixedLayer>
      <nav
        aria-label={t('main')}
        className="fixed inset-x-0 bottom-0 z-5 border-t border-border bg-[color-mix(in_oklab,var(--surface)_92%,transparent)] px-4 pt-2 pb-[max(12px,var(--tg-safe-bottom,0px))] backdrop-blur-md"
      >
        <div className="mx-auto grid max-w-[640px] grid-cols-3 gap-2">
          {TABS.map((tab) => {
            const current = tab.id === active;
            return (
              <Link
                key={tab.id}
                href={tab.href}
                replace
                aria-current={current ? 'page' : undefined}
                className={cn(
                  'relative flex h-14 flex-col items-center justify-center gap-1 rounded-2xl text-[11px] leading-none font-extrabold no-underline focus-visible:outline-2 focus-visible:outline-ring',
                  current
                    ? 'text-primary-soft-foreground hover:text-primary-soft-foreground'
                    : 'text-foreground-muted hover:text-foreground-muted',
                )}
              >
                {current ? (
                  <m.span
                    layoutId={PILL_ID}
                    aria-hidden="true"
                    data-tab-pill=""
                    transition={{ duration: DURATION.slow, ease: EASE.standard }}
                    className="absolute inset-0 rounded-2xl bg-primary-soft"
                  />
                ) : null}
                <span className="relative grid h-[30px] w-14 place-items-center">
                  <Icon icon={tab.icon} size={19} />
                </span>
                <span className="relative">{t(tab.id)}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </FixedLayer>
  );
}
