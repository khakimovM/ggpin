// Package labels of the games. Thousands are grouped with a no-break space, so a label never wraps
// inside a number (the same rule as the Stars packs of the seed).

export interface PackLabels {
  readonly uz: string;
  readonly ru: string;
}

const NBSP = ' ';

export function groupedNumber(value: number): string {
  return String(value).replace(/\B(?=(\d{3})+$)/g, NBSP);
}

const RU_PLURAL = new Intl.PluralRules('ru');
const RU_DIAMONDS: Readonly<Partial<Record<Intl.LDMLPluralRule, string>>> = {
  one: 'алмаз',
  few: 'алмаза',
  many: 'алмазов',
};

export function diamondLabels(quantity: number): PackLabels {
  const number = groupedNumber(quantity);
  return {
    uz: `${number} olmos`,
    ru: `${number} ${RU_DIAMONDS[RU_PLURAL.select(quantity)] ?? 'алмазов'}`,
  };
}

/** A currency with a name of its own (UC, Gold, Bonds): the game's word in both languages. */
export function unitLabels(unit: string): (quantity: number) => PackLabels {
  return (quantity) => {
    const label = `${groupedNumber(quantity)} ${unit}`;
    return { uz: label, ru: label };
  };
}
