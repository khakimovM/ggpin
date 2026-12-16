import { describe, expect, it } from 'vitest';
import {
  ADMIN_MARKUP_MAX_PACKAGES,
  AdminConfirmationBodySchema,
  AdminProductMarkupBodySchema,
  adminConfirmationCanonical,
  formulaPackages,
  sameMarkups,
} from './index';

const A = 'cmsku000000000000000000001';
const B = 'cmsku000000000000000000002';
const PRODUCT = 'cmproduct00000000000000001';
const packages = [
  { id: A, markupBps: 1500 },
  { id: B, markupBps: 2000 },
];
const body = { markupBps: 1000, packages, reason: 'O‘yinlar ustamasi 10 foiz' };

describe('AdminProductMarkupBodySchema', () => {
  it('takes 0..10 000 bps, the packages seen and a reason; nothing else', () => {
    for (const markupBps of [0, 1000, 10_000]) {
      expect(AdminProductMarkupBodySchema.safeParse({ ...body, markupBps }).success).toBe(true);
    }
    const { reason: _reason, ...noReason } = body;
    const bad = [
      { ...body, markupBps: -1 },
      { ...body, markupBps: 10_001 },
      { ...body, markupBps: 10.5 },
      { ...body, markupBps: '1000' },
      { ...body, packages: [] },
      { ...body, packages: [{ id: A }] },
      { ...body, packages: [{ id: A, markupBps: 1, fixedPriceTiyin: '1' }] },
      { ...body, minMarginTiyin: '0' },
      noReason,
      { ...body, reason: 'qisqa' },
    ];
    for (const one of bad) expect(AdminProductMarkupBodySchema.safeParse(one).success).toBe(false);
  });

  it('names at most ADMIN_MARKUP_MAX_PACKAGES packages', () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `cmsku${String(i).padStart(21, '0')}`,
        markupBps: 0,
      }));
    const parse = (n: number) =>
      AdminProductMarkupBodySchema.safeParse({ ...body, packages: many(n) }).success;
    expect(parse(ADMIN_MARKUP_MAX_PACKAGES)).toBe(true);
    expect(parse(ADMIN_MARKUP_MAX_PACKAGES + 1)).toBe(false);
  });
});

describe('the markup code binding', () => {
  const canonical = (over: object) =>
    adminConfirmationCanonical(
      AdminConfirmationBodySchema.parse({
        action: 'catalog.productMarkup',
        targetId: PRODUCT,
        markupBps: 1000,
        packages,
        ...over,
      }),
    );

  it('differs for another percent, product or set of packages', () => {
    const one = canonical({});
    expect(canonical({ markupBps: 1001 })).not.toBe(one);
    expect(canonical({ targetId: 'cmproduct00000000000000002' })).not.toBe(one);
    expect(canonical({ packages: packages.slice(0, 1) })).not.toBe(one);
    expect(canonical({ packages: [{ id: A, markupBps: 1 }, packages[1]] })).not.toBe(one);
    expect(canonical({})).toBe(one);
  });
});

describe('formulaPackages / sameMarkups', () => {
  it('a fixed price takes a package out of the formula set', () => {
    const rows = [
      { id: A, fixedPriceTiyin: null },
      { id: B, fixedPriceTiyin: '100' },
    ];
    expect(formulaPackages(rows).map((row) => row.id)).toEqual([A]);
  });

  it('the same packages in any order; a missing, extra, repeated or repriced one is not', () => {
    expect(sameMarkups(packages, [...packages].reverse())).toBe(true);
    expect(sameMarkups(packages, packages.slice(0, 1))).toBe(false);
    expect(sameMarkups(packages.slice(0, 1), packages)).toBe(false);
    const [first] = packages;
    expect(
      sameMarkups(
        packages,
        [first, first].flatMap((row) => (row ? [row] : [])),
      ),
    ).toBe(false);
    expect(
      sameMarkups(packages, [
        { id: A, markupBps: 1501 },
        { id: B, markupBps: 2000 },
      ]),
    ).toBe(false);
  });
});
