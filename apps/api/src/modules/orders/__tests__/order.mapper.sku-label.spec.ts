import {
  OrderDetailSchema,
  OrderSchema,
  ResourceIdSchema,
  TiyinStringSchema,
  orderStatusSchema,
} from '@repo/shared';
import { z } from 'zod';
import { toOrderDetail, toOrderDto } from '../entities/order.mapper';
import { detailRow, orderRow } from './orders.fixtures';

// D-107 (3): `skuLabel` is sent for a game order only. A FROZEN copy of the strict order schema of
// the web releases before the key existed: tabs still open on them read every answer with it. Never
// derive it from OrderSchema, or it would follow the change it guards against.
const OldOrderSchema = z.strictObject({
  id: ResourceIdSchema,
  number: z.number().int().positive(),
  status: orderStatusSchema,
  productId: ResourceIdSchema,
  productSlug: z.string(),
  productName: z.string().min(1),
  skuId: ResourceIdSchema.nullable(),
  quantity: z.number().int().positive(),
  recipient: z.strictObject({
    displayName: z.string().min(1).max(128),
    fields: z.record(z.string(), z.string().min(1).max(128)),
  }),
  priceTiyin: TiyinStringSchema,
  discountTiyin: TiyinStringSchema,
  totalTiyin: TiyinStringSchema,
  currency: z.literal('UZS'),
  createdAt: z.iso.datetime(),
  deliveredAt: z.iso.datetime().nullable(),
});
const OldOrderDetailSchema = OldOrderSchema.extend({
  timeline: z.array(z.strictObject({ status: orderStatusSchema, at: z.iso.datetime() })).min(1),
  voucher: z.strictObject({ code: z.string() }).nullable(),
});

const game = {
  product: {
    slug: 'mobile-legends',
    nameUz: 'Mobile Legends',
    nameRu: 'Mobile Legends',
    deliveryType: 'GAME_ID',
  },
  sku: { labelUz: '86 olmos', labelRu: '86 алмазов' },
  recipient: { playerId: '0012345678', zone: '0231', displayName: 'Layla' },
} as const;

describe('order skuLabel (D-107)', () => {
  it.each([
    ['a pack', {}],
    ['a free quantity', { skuId: null, sku: null }],
    ['a broken recipient without a username', { recipient: { displayName: 'Aziz' } }],
  ])('Telegram, %s: no such key, so a tab of an old release still reads it', (_case, over) => {
    const dto = toOrderDto(orderRow(over), 'uz');
    expect(Object.keys(dto)).not.toContain('skuLabel');
    expect(OldOrderSchema.parse(dto)).toStrictEqual(dto);
    const detail = toOrderDetail(detailRow(over), 'ru');
    expect(OldOrderDetailSchema.parse(detail)).toStrictEqual(detail);
  });

  it('game: the pack in the asked language; the product kept its own name', () => {
    const uz = toOrderDto(orderRow(game), 'uz');
    expect(uz).toMatchObject({ productName: 'Mobile Legends', skuLabel: '86 olmos' });
    expect(OrderSchema.parse(uz)).toStrictEqual(uz);
    const ru = toOrderDetail(detailRow(game), 'ru');
    expect(ru.skuLabel).toBe('86 алмазов');
    expect(OrderDetailSchema.parse(ru)).toStrictEqual(ru);
    // What the guard above is for: the old schema refuses the key.
    expect(OldOrderSchema.safeParse(uz).success).toBe(false);
  });

  it('game without a pack: null, never an empty text', () => {
    const dto = toOrderDto(orderRow({ ...game, skuId: null, sku: null }), 'uz');
    expect(dto).toHaveProperty('skuLabel', null);
  });
});
