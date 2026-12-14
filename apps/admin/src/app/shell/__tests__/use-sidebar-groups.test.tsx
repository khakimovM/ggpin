import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { SectionGroupId } from '../../sections';
import { SIDEBAR_STORAGE_KEY, useSidebarGroups } from '../use-sidebar-groups';

const IDS: readonly SectionGroupId[] = [
  'main',
  'catalog',
  'finance',
  'infra',
  'marketing',
  'system',
];

function setHeight(px: number) {
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: px });
}

afterEach(() => {
  window.localStorage.clear();
  setHeight(768);
});

describe('useSidebarGroups', () => {
  it('opens everything on a tall window', () => {
    setHeight(900);
    const { result } = renderHook(() => useSidebarGroups(IDS, 'finance'));
    expect(result.current.collapsed.size).toBe(0);
  });

  it('on a short window folds every group but «Asosiy» and the current one', () => {
    setHeight(700);
    const { result } = renderHook(() => useSidebarGroups(IDS, 'finance'));
    expect([...result.current.collapsed].sort()).toEqual([
      'catalog',
      'infra',
      'marketing',
      'system',
    ]);
  });

  it('keeps the choice in localStorage and unfolds the group of a page that is opened', () => {
    const { result, rerender } = renderHook(
      ({ current }: { current: SectionGroupId | null }) => useSidebarGroups(IDS, current),
      { initialProps: { current: 'main' as SectionGroupId | null } },
    );
    act(() => result.current.toggle('main'));
    expect(result.current.collapsed.has('main')).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(SIDEBAR_STORAGE_KEY) ?? '[]')).toContain('main');
    rerender({ current: 'system' });
    expect(result.current.collapsed.has('system')).toBe(false);
    const again = renderHook(() => useSidebarGroups(IDS, null));
    expect(again.result.current.collapsed.has('main')).toBe(true);
    expect(again.result.current.collapsed.has('system')).toBe(false);
  });

  it('ignores a broken stored value', () => {
    setHeight(700);
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, '{oops');
    const { result } = renderHook(() => useSidebarGroups(IDS, 'main'));
    expect(result.current.collapsed.has('main')).toBe(false);
    expect(result.current.collapsed.has('catalog')).toBe(true);
  });
});
