import { parseUnits } from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { poolSwapOut } from './swap';

describe('poolSwapOut (constant product with fee, floor)', () => {
  it('prices a swap below the fee-less curve', () => {
    // 1000/1000 pool, selling 100 at 30 bps:
    //   9970 * 1000 * 100 / (1000*10000 + 100*9970) = 906.610893...
    const out = poolSwapOut(
      parseUnits('1000'),
      parseUnits('1000'),
      parseUnits('100'),
      30n,
    );
    expect(out).toBe(906_610_893n);
    // Fee-less curve would pay 909.090909... — the fee is strictly withheld.
    const feeless = poolSwapOut(
      parseUnits('1000'),
      parseUnits('1000'),
      parseUnits('100'),
      0n,
    );
    expect(feeless).toBe(909_090_909n);
    expect(out).toBeLessThan(feeless);
  });

  it('rounds the quote DOWN to the stroop', () => {
    // 3 stroops in against a 1/1 pool at 0 bps: 1 * 3 / (1 + 3) = 0.75 -> 0
    expect(poolSwapOut(1n, 1n, 3n, 0n)).toBe(0n);
    // 7 stroops out of a 10-stroop reserve: 10 * 7 / (10 + 7) = 4.11... -> 4
    expect(poolSwapOut(10n, 10n, 7n, 0n)).toBe(4n);
  });

  it('rejects empty pools, zero input, and out-of-range fees', () => {
    expect(() => poolSwapOut(0n, 10n, 1n, 30n)).toThrow(RangeError);
    expect(() => poolSwapOut(10n, 0n, 1n, 30n)).toThrow(RangeError);
    expect(() => poolSwapOut(10n, 10n, 0n, 30n)).toThrow(RangeError);
    expect(() => poolSwapOut(10n, 10n, 1n, -1n)).toThrow(RangeError);
    expect(() => poolSwapOut(10n, 10n, 1n, 10_000n)).toThrow(RangeError);
  });
});
