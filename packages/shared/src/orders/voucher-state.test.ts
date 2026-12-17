import { describe, expect, it } from 'vitest';
import { OrderDetailSchema, VOUCHER_STATES, VoucherStateSchema } from '../index';

describe('VoucherState', () => {
  it('is exactly PENDING, READY, REVEALED', () => {
    expect(VOUCHER_STATES).toEqual(['PENDING', 'READY', 'REVEALED']);
    expect(VoucherStateSchema.safeParse('SOLD').success).toBe(false);
  });

  it('leaves the order answer as docs/04 has it: voucher is { code } or null', () => {
    const { voucher } = OrderDetailSchema.shape;
    expect(voucher.parse(null)).toBeNull();
    expect(voucher.parse({ code: 'ABCDE' })).toEqual({ code: 'ABCDE' });
    expect(voucher.safeParse({ code: 'ABCDE', state: 'READY' }).success).toBe(false);
  });
});
