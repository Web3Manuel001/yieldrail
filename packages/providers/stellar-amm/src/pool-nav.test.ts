import { parseUnits } from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { poolNavPerShare, poolPositionValue } from './pool-nav';

describe('poolNavPerShare (reserves × 1e7 ÷ total shares, round DOWN)', () => {
  it('floors a fractional NAV instead of rounding up', () => {
    // 100 reserves over 3 shares = 33.3333333... per share -> 33.3333333
    const nav = poolNavPerShare(parseUnits('100'), parseUnits('3'));
    expect(nav).toBe(parseUnits('33.3333333'));
    expect(nav).toBeLessThan(parseUnits('33.3333334'));
  });

  it('returns the exact NAV when the division is clean', () => {
    const nav = poolNavPerShare(parseUnits('100'), parseUnits('25'));
    expect(nav).toBe(parseUnits('4'));
  });

  it('rejects a pool with no shares and negative reserves', () => {
    expect(() => poolNavPerShare(parseUnits('100'), 0n)).toThrow(RangeError);
    expect(() => poolNavPerShare(-1n, parseUnits('40'))).toThrow(RangeError);
  });
});

describe('poolPositionValue (shares × reserves ÷ total, round DOWN)', () => {
  it('values a position exactly and returns the division remainder', () => {
    // 3 of 40 shares against 101.0000001 reserves:
    //   30_000_000 × 1_010_000_001 ÷ 400_000_000
    //   = 75_750_000 with remainder 30_000_000 (never paid out).
    const { value, remainder } = poolPositionValue(
      parseUnits('3'),
      parseUnits('101.0000001'),
      parseUnits('40'),
    );
    expect(value).toBe(75_750_000n);
    expect(remainder).toBe(30_000_000n);
    // The remainder is what was dropped by rounding down:
    expect(value * parseUnits('40') + remainder).toBe(
      parseUnits('3') * parseUnits('101.0000001'),
    );
  });

  it('never rounds a position value up', () => {
    // 1 of 3 shares against 10 reserves = 3.3333333... -> 3.3333333, never 3.3333334.
    const { value, remainder } = poolPositionValue(
      parseUnits('1'),
      parseUnits('10'),
      parseUnits('3'),
    );
    expect(value).toBe(parseUnits('3.3333333'));
    expect(remainder).toBeGreaterThan(0n);
    expect(value).toBeLessThan(parseUnits('3.3333334'));
  });

  it('rejects invalid pool state', () => {
    expect(() => poolPositionValue(parseUnits('1'), parseUnits('10'), 0n)).toThrow(
      RangeError,
    );
    expect(() =>
      poolPositionValue(-1n, parseUnits('10'), parseUnits('3')),
    ).toThrow(RangeError);
    expect(() =>
      poolPositionValue(parseUnits('1'), -1n, parseUnits('3')),
    ).toThrow(RangeError);
  });
});
