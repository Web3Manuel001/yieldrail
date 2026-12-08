import { parseUnits } from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { applyBps, depositBounds, withdrawBounds, type PoolState } from './bounds';

const STATE: PoolState = {
  assetA: 'USDC:issuer',
  assetB: 'USTBL:issuer',
  reserveA: parseUnits('100'),
  reserveB: parseUnits('40'),
  totalShares: parseUnits('40'),
};

describe('applyBps (integer math, round DOWN)', () => {
  it('applies basis points in both directions with floor rounding', () => {
    expect(applyBps(parseUnits('10'), 50n, 'down')).toBe(parseUnits('9.95'));
    expect(applyBps(parseUnits('10'), 50n, 'up')).toBe(parseUnits('10.05'));
    // 1 stroop at 50 bps down floors to 0 — never rounds into the trader's favour.
    expect(applyBps(1n, 50n, 'down')).toBe(0n);
  });

  it('rejects negative inputs and down-tolerance above 100%', () => {
    expect(() => applyBps(-1n, 50n, 'down')).toThrow(RangeError);
    expect(() => applyBps(1n, -1n, 'up')).toThrow(RangeError);
    expect(() => applyBps(1n, 10_001n, 'down')).toThrow(RangeError);
  });
});

describe('depositBounds', () => {
  it('caps asset B at the proportional amount plus slippage headroom', () => {
    // Price 100/40 = 2.5: 10 A needs 4 B; +50 bps headroom -> 4.02 B.
    const bounds = depositBounds(STATE, parseUnits('10'), 50n);
    expect(bounds.maxAmountA).toBe(parseUnits('10'));
    expect(bounds.maxAmountB).toBe(parseUnits('4.02'));
    expect(bounds.minPrice).toBe('2.4875');
    expect(bounds.maxPrice).toBe('2.5125');
  });

  it('rejects zero amounts and empty pools', () => {
    expect(() => depositBounds(STATE, 0n, 50n)).toThrow(RangeError);
    expect(() =>
      depositBounds({ ...STATE, reserveA: 0n }, parseUnits('10'), 50n),
    ).toThrow(RangeError);
  });
});

describe('withdrawBounds', () => {
  it('floors each minimum receipt by the share of reserves', () => {
    // 10 of 40 shares: 25 A and 10 B gross, less 50 bps tolerance.
    const bounds = withdrawBounds(STATE, parseUnits('10'), 50n);
    expect(bounds.minAmountA).toBe(parseUnits('24.875'));
    expect(bounds.minAmountB).toBe(parseUnits('9.95'));
  });

  it('rejects zero shares and pools with no shares', () => {
    expect(() => withdrawBounds(STATE, 0n, 50n)).toThrow(RangeError);
    expect(() =>
      withdrawBounds({ ...STATE, totalShares: 0n }, parseUnits('1'), 50n),
    ).toThrow(RangeError);
  });
});
