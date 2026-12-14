import { describe, expect, it } from 'vitest';
import { axisTicks, tickIndexes } from '../chart-ticks';

describe('x-axis ticks', () => {
  it('spreads up to six positions evenly and keeps both ends', () => {
    expect(tickIndexes(0)).toEqual([]);
    expect(tickIndexes(1)).toEqual([0]);
    expect(tickIndexes(2)).toEqual([0, 1]);
    expect(tickIndexes(7)).toEqual([0, 1, 2, 4, 5, 6]);
    expect(tickIndexes(30)).toEqual([0, 6, 12, 17, 23, 29]);
    expect(tickIndexes(90, 4)).toEqual([0, 30, 59, 89]);
  });

  it('pairs each position with its label', () => {
    expect(axisTicks(['a', 'b', 'c'], 2)).toEqual([
      { index: 0, label: 'a' },
      { index: 2, label: 'c' },
    ]);
  });
});
