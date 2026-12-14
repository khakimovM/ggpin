import { BRAND } from '@repo/shared';
import { Logo, PageTransition, Sidebar, type SidebarGroup } from '@repo/ui';
import { Link, Outlet, useLocation } from 'react-router';
import { useTranslations } from 'use-intl';
import { SECTION_GROUPS, groupOf, sectionOf } from '../sections';
import { ShellHeader } from './ShellHeader';
import { useSidebarGroups } from './use-sidebar-groups';

const GROUP_IDS = SECTION_GROUPS.map((group) => group.id);

/**
 * The signed-in frame (Admin.dc.html): sidebar (248px from 1024, a 64px rail below), sticky header
 * and the page. Every section is listed for every role; a section the role may not open shows the
 * lock state (Q13), so the menu does not reshuffle between roles.
 */
export function AppShell() {
  const t = useTranslations();
  const { pathname } = useLocation();
  const sidebar = useSidebarGroups(GROUP_IDS, groupOf(pathname));
  const groups: SidebarGroup[] = SECTION_GROUPS.map((group) => ({
    id: group.id,
    title: t(`admin.nav.groups.${group.id}`),
    items: group.sections.map((section) => ({
      id: section.id,
      label: t(`admin.nav.${section.id}`),
      icon: section.icon,
      href: section.path,
    })),
  }));

  return (
    // --shell-header-h: the sticky header height, the one source for every sticky element below it.
    <div className="grid min-h-dvh grid-cols-[64px_minmax(0,1fr)] [--shell-header-h:60px] bg-background text-[13px] text-foreground lg:grid-cols-[248px_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only z-50 rounded-sm bg-primary px-3 py-2 font-bold text-primary-foreground focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {t('admin.shell.skipToContent')}
      </a>
      <Sidebar
        label={t('admin.shell.menu')}
        className="sticky top-0 h-dvh min-h-0 self-start"
        currentId={sectionOf(pathname)?.id ?? null}
        groups={groups}
        collapsedGroups={sidebar.collapsed}
        onToggleGroup={sidebar.toggle}
        header={
          <>
            <Logo variant="mark" size={30} name={BRAND.name} decorative />
            <span className="hidden font-display text-[17px] leading-none font-bold tracking-[-.04em] lg:inline">
              {BRAND.name}
            </span>
            <span className="ml-auto hidden h-5 items-center rounded-xs bg-muted px-1.5 text-[10px] leading-none font-extrabold tracking-[.04em] text-foreground-muted lg:inline-flex">
              {t('admin.shell.badge')}
            </span>
          </>
        }
        renderLink={({ href, children, ...rest }) => (
          <Link to={href} {...rest}>
            {children}
          </Link>
        )}
      />
      <div className="flex min-h-dvh min-w-0 flex-col">
        <ShellHeader />
        <main
          id="main"
          tabIndex={-1}
          className="flex min-w-0 flex-1 flex-col px-4 pt-5 pb-10 focus:outline-none lg:px-6"
        >
          {/* Keyed by the path: each section plays the page enter (fade + 16px); tabs and drawers do not. */}
          <PageTransition
            key={pathname}
            className="flex min-w-0 flex-1 flex-col"
            contentClassName="flex min-w-0 flex-1 flex-col gap-4"
          >
            <Outlet />
          </PageTransition>
        </main>
      </div>
    </div>
  );
}
