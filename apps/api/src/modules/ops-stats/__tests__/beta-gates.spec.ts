import { betaGates, percent, type GateInput } from '../beta-gates';

// The beta exit criteria (D-73 (13), docs/11 phase 11) at their exact edges: integer arithmetic,
// no rounding can move an order across a threshold.

const input = (over: Partial<GateInput>): GateInput => ({
  total: 200,
  deliveredInSla: 200,
  pendingSla: 0,
  reviewEver: 0,
  mayEnterReview: 0,
  ...over,
});

describe('percent', () => {
  it('two decimals, rounded down, "-" for an empty base', () => {
    expect(percent(198, 200)).toBe('99.00%');
    expect(percent(1, 3)).toBe('33.33%');
    expect(percent(2, 3)).toBe('66.66%');
    expect(percent(1, 200)).toBe('0.50%');
    expect(percent(0, 5)).toBe('0.00%');
    expect(percent(5, 5)).toBe('100.00%');
    expect(percent(0, 0)).toBe('-');
  });
});

describe('betaGates', () => {
  it('delivery: exactly 99 % passes, one order less fails', () => {
    expect(betaGates(input({ deliveredInSla: 198 })).delivery).toBe('PASS');
    expect(betaGates(input({ deliveredInSla: 197 })).delivery).toBe('FAIL');
    // 990 of 1 000 is exactly 99 %; 989 is not.
    expect(betaGates(input({ total: 1000, deliveredInSla: 990 })).delivery).toBe('PASS');
    expect(betaGates(input({ total: 1000, deliveredInSla: 989 })).delivery).toBe('FAIL');
  });

  it('delivery: PENDING while orders younger than 24 h can still lift it, FAIL when they cannot', () => {
    expect(betaGates(input({ deliveredInSla: 190, pendingSla: 8 })).delivery).toBe('PENDING');
    expect(betaGates(input({ deliveredInSla: 190, pendingSla: 7 })).delivery).toBe('FAIL');
    // Already at 99 %: open young orders cannot lower it.
    expect(betaGates(input({ deliveredInSla: 198, pendingSla: 2 })).delivery).toBe('PASS');
  });

  it('review: 0.5 % exactly fails (strictly under), just under passes', () => {
    expect(betaGates(input({ reviewEver: 1 })).review).toBe('FAIL'); // 1 / 200 = 0.5 %
    expect(betaGates(input({ total: 201, deliveredInSla: 201, reviewEver: 1 })).review).toBe(
      'PASS',
    );
    expect(betaGates(input({ total: 1000, deliveredInSla: 1000, reviewEver: 4 })).review).toBe(
      'PASS',
    );
    expect(betaGates(input({ total: 1000, deliveredInSla: 1000, reviewEver: 5 })).review).toBe(
      'FAIL',
    );
  });

  it('review: PENDING when the open orders could still push it to the limit', () => {
    const g = betaGates(
      input({ total: 1000, deliveredInSla: 995, reviewEver: 4, mayEnterReview: 1 }),
    );
    expect(g.review).toBe('PENDING');
  });

  it('verdict: FAIL wins, then too few orders, then PENDING, else PASS', () => {
    expect(betaGates(input({})).verdict).toBe('PASS');
    expect(betaGates(input({ reviewEver: 3 })).verdict).toBe('FAIL');
    expect(betaGates(input({ total: 199, deliveredInSla: 199 }))).toEqual({
      minOrders: 'SHORT',
      delivery: 'PASS',
      review: 'PASS',
      verdict: 'NOT_ENOUGH_ORDERS',
    });
    expect(betaGates(input({ total: 199, deliveredInSla: 150 })).verdict).toBe('FAIL');
    expect(betaGates(input({ deliveredInSla: 190, pendingSla: 10 })).verdict).toBe('PENDING');
  });

  it('no orders: no data, not a pass', () => {
    expect(
      betaGates({ total: 0, deliveredInSla: 0, pendingSla: 0, reviewEver: 0, mayEnterReview: 0 }),
    ).toEqual({
      minOrders: 'SHORT',
      delivery: 'NO_DATA',
      review: 'NO_DATA',
      verdict: 'NOT_ENOUGH_ORDERS',
    });
  });
});
