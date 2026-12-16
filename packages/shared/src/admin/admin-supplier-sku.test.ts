import { expect, it } from 'vitest';
import { AdminSkuSchema, AdminSkuUpdateBodySchema } from './admin-catalog-schemas';
import { AdminConfirmationBodySchema } from './admin-confirm-schemas';

// D-109 (4): a supplier code ends up in the supplier's URLs, so the panel writes only a plain one.
const GOOD = ['60', 'S-60', 'MB-UC-60', 'sim-mlbb/86', 'code_1.a', 'a'.repeat(128), null];
const BAD = [
  '',
  'a b',
  'a//b',
  'a/b/c',
  '/a',
  'a/',
  '.',
  '.a',
  'a/.',
  'a/.b',
  './a',
  '..',
  'a/../b',
  'a/..',
  'a..b',
  'a?b=1',
  'a#b',
  'a%2Fb',
  'a\\b',
  'kod–60',
  'a\nb',
  'a'.repeat(129),
];

it('a written supplier code: letters, digits, "-", "_", "." and one "/"; no part starts with "."', () => {
  const written = (supplierSku: string | null) => [
    AdminSkuUpdateBodySchema.safeParse({ supplierSku }).success,
    AdminConfirmationBodySchema.safeParse({
      action: 'catalog.skuUpdate',
      targetId: 'cmsku0000000000000000001',
      supplierSku,
    }).success,
  ];
  for (const code of GOOD) expect(written(code), String(code)).toEqual([true, true]);
  for (const code of BAD) expect(written(code), JSON.stringify(code)).toEqual([false, false]);
});

it('a stored code of any older shape is still read', () => {
  const stored = {
    id: 'cmsku0000000000000000001',
    tab: null,
    labelUz: '60 UC',
    labelRu: '60 UC',
    quantity: 60,
    supplierSku: 'eski kod / 60 / x',
    markupBps: 0,
    minMarginTiyin: '0',
    fixedPriceTiyin: null,
    isActive: true,
    sort: 0,
  };
  expect(AdminSkuSchema.parse(stored).supplierSku).toBe('eski kod / 60 / x');
});
