import { useEffect, useState } from 'react';
import type { SectionGroupId } from '../sections';

// UI preference only (which menu groups are folded): no session, token or personal data.
export const SIDEBAR_STORAGE_KEY = 'admin.sidebar.collapsed.v1';

// The whole open menu (60px header + 6 group titles + 14 rows of 32px) needs about 710px; a shorter
// window starts folded, a taller one shows everything until the admin folds something.
export const SIDEBAR_FIT_HEIGHT = 720;

function defaultFold(groupIds: readonly string[], currentGroup: string | null): Set<string> {
  if (window.innerHeight >= SIDEBAR_FIT_HEIGHT) return new Set();
  return new Set(groupIds.filter((id) => id !== 'main' && id !== currentGroup));
}

function readStored(known: readonly string[]): Set<string> | null {
  try {
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return new Set(
      parsed.filter((id): id is string => typeof id === 'string' && known.includes(id)),
    );
  } catch {
    // Storage blocked or a broken value: start from the default fold.
    return null;
  }
}

/**
 * Which sidebar groups are folded. On the first visit a window too short for the whole menu folds
 * every group except «Asosiy» and the current page's own, so the menu fits one screen; after that the admin's choice is kept in
 * localStorage. Opening a page always unfolds its group, so the current item is never hidden.
 */
export function useSidebarGroups(
  groupIds: readonly SectionGroupId[],
  currentGroup: SectionGroupId | null,
) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(
    () => readStored(groupIds) ?? defaultFold(groupIds, currentGroup),
  );
  const [seenGroup, setSeenGroup] = useState(currentGroup);
  if (seenGroup !== currentGroup) {
    setSeenGroup(currentGroup);
    if (currentGroup !== null && collapsed.has(currentGroup)) {
      const next = new Set(collapsed);
      next.delete(currentGroup);
      setCollapsed(next);
    }
  }
  useEffect(() => {
    try {
      window.localStorage.setItem(SIDEBAR_STORAGE_KEY, JSON.stringify([...collapsed]));
    } catch {
      // A blocked storage only loses the preference.
    }
  }, [collapsed]);
  const toggle = (id: string) => {
    setCollapsed((before) => {
      const next = new Set(before);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  return { collapsed, toggle };
}
