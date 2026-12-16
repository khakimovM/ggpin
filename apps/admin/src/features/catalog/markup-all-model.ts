import {
  formulaPackages,
  type AdminMarkupPackages,
  type AdminProductDetailResponse,
} from '@repo/shared';

type Sku = AdminProductDetailResponse['skus'][number];

export interface MarkupGroup {
  /** The markup these packages have now. */
  fromBps: number;
  count: number;
}

export interface MarkupPlan {
  /** Every formula package as this page shows it: sent with the action and bound into the code. */
  packages: AdminMarkupPackages;
  /** The packages that change, grouped by the markup they have now (lowest first). */
  groups: MarkupGroup[];
  changing: number;
  /** How many of the changing ones are switched off (their price changes too). */
  inactive: number;
  /** How many of the changing ones have no minimum margin: nothing but the markup covers a loss. */
  noMargin: number;
  /** Already at the asked markup. */
  same: number;
  /** Packages with a fixed price: their price does not use the markup, they are left alone. */
  fixed: number;
}

/** What one markup for the whole product would do to the packages on the page. */
export function markupPlan(skus: readonly Sku[], toBps: number): MarkupPlan {
  const formula = formulaPackages(skus);
  const changing = formula.filter((sku) => sku.markupBps !== toBps);
  const counts = new Map<number, number>();
  for (const sku of changing) counts.set(sku.markupBps, (counts.get(sku.markupBps) ?? 0) + 1);
  return {
    packages: formula.map(({ id, markupBps }) => ({ id, markupBps })),
    groups: [...counts]
      .map(([fromBps, count]) => ({ fromBps, count }))
      .sort((a, b) => a.fromBps - b.fromBps),
    changing: changing.length,
    inactive: changing.filter((sku) => !sku.isActive).length,
    noMargin: changing.filter((sku) => sku.minMarginTiyin === '0').length,
    same: formula.length - changing.length,
    fixed: skus.length - formula.length,
  };
}
