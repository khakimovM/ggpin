import type { CatalogProductDetail, CatalogSku } from '@repo/shared';

/**
 * The groups this release has a name for (the catalog's `tab` is an i18n key), in the order they
 * are shown: the currency first, then bundles and passes. An order of our own, because the catalog
 * lists packages by quantity and a weekly pass has quantity 1.
 */
const KNOWN_TABS = new Map([
  ['store.product.tabs.uc', 'uc'],
  ['store.product.tabs.diamonds', 'diamonds'],
  ['store.product.tabs.bundles', 'bundles'],
  ['store.product.tabs.passes', 'passes'],
] as const);
type TabText = { key: 'uc' | 'diamonds' | 'bundles' | 'passes' | 'other'; text?: undefined };
type KnownTab = typeof KNOWN_TABS extends Map<infer Key, unknown> ? Key : never;
const isKnownTab = (tab: string): tab is KnownTab =>
  (KNOWN_TABS as ReadonlyMap<string, unknown>).has(tab);
const ORDER: readonly string[] = [...KNOWN_TABS.keys()];
const KEY_LIKE = /^[a-z][A-Za-z0-9]*(\.[A-Za-z0-9]+)+$/;

/**
 * Packages the catalog put in no group, when others are grouped: they must stay reachable. Not an
 * empty string, which is Radix's "nothing selected"; the line break keeps it apart from any group
 * of the catalog (a group's name is one trimmed line).
 */
export const UNGROUPED = '\nungrouped';

export const groupOf = (sku: CatalogSku): string => sku.tab ?? UNGROUPED;

/** The product's groups in display order: known ones, then others as listed, ungrouped last. */
export function tabsOf(product: Pick<CatalogProductDetail, 'skus'>): string[] {
  const seen = [...new Set(product.skus.map(groupOf))];
  if (seen.every((tab) => tab === UNGROUPED)) return [];
  const rank = (tab: string) => {
    if (tab === UNGROUPED) return ORDER.length + 1;
    const index = ORDER.indexOf(tab);
    return index === -1 ? ORDER.length : index;
  };
  return seen.sort((a, b) => rank(a) - rank(b));
}

/**
 * The `store.product.tabs.*` text of a group, or the group's own words when an operator typed a
 * plain name. A key this release does not know is never shown raw: it is "other".
 */
export function tabText(tab: string): TabText | { key?: undefined; text: string } {
  const key = isKnownTab(tab) ? KNOWN_TABS.get(tab) : undefined;
  if (key !== undefined) return { key };
  return tab === UNGROUPED || KEY_LIKE.test(tab) ? { key: 'other' } : { text: tab };
}
