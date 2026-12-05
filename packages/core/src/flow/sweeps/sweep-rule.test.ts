import { describe, expect, it } from 'vitest';

import { stroops } from '../../money/money';
import {
  DEFAULT_MIN_SWEEP_MINOR,
  createSweepRule,
  decideSweep,
  sweepThresholds,
} from './sweep-rule';

function rule(overrides: Partial<Parameters<typeof createSweepRule>[0]> = {}) {
  const created = createSweepRule({
    id: 'rule-1',
    investorId: 'inv-1',
    productId: 'USTBL',
    keepIdleMinor: 100_000_000n,
    enabled: true,
    ...overrides,
  });
  if (!created.ok) throw created.error;
  return created.value;
}

describe('createSweepRule', () => {
  it('defaults the dust floor to 1 USDC and keeps the idle floor', () => {
    const created = rule();
    expect(created.keepIdleMinor).toBe(100_000_000n);
    expect(created.minSweepMinor).toBe(DEFAULT_MIN_SWEEP_MINOR);
    expect(created.enabled).toBe(true);
  });

  it('rejects a negative idle floor', () => {
    const created = createSweepRule({
      id: 'r',
      investorId: 'inv-1',
      productId: 'USTBL',
      keepIdleMinor: -1n,
      enabled: true,
    });
    expect(created.ok).toBe(false);
    if (created.ok) throw new Error('expected a failure');
    expect(created.error.code).toBe('VALIDATION');
  });

  it('rejects a non-positive dust floor', () => {
    const thresholds = sweepThresholds(0n, 0n);
    expect(thresholds.ok).toBe(false);
    if (thresholds.ok) throw new Error('expected a failure');
    expect(thresholds.error.code).toBe('VALIDATION');
  });

  it('rejects blank investor and product ids', () => {
    expect(createSweepRule({ ...rule(), id: ' ', investorId: 'x' }).ok).toBe(
      false,
    );
    expect(createSweepRule({ ...rule(), productId: ' ' }).ok).toBe(false);
  });
});

describe('decideSweep', () => {
  it('sweeps exactly the excess above the idle floor', () => {
    const decision = decideSweep(rule(), stroops(150_000_000n));
    expect(decision).toEqual({ action: 'sweep', amount: 50_000_000n });
  });

  it('does nothing when the balance equals the idle floor', () => {
    expect(decideSweep(rule(), stroops(100_000_000n))).toEqual({
      action: 'skip',
      reason: 'below-threshold',
    });
  });

  it('does nothing when the balance is under the idle floor', () => {
    expect(decideSweep(rule(), stroops(99_000_000n))).toEqual({
      action: 'skip',
      reason: 'below-threshold',
    });
  });

  it('skips a sub-minimum excess as dust', () => {
    const decision = decideSweep(rule(), stroops(100_500_000n));
    expect(decision).toEqual({ action: 'skip', reason: 'dust' });
  });

  it('sweeps an excess exactly at the dust floor', () => {
    const decision = decideSweep(rule(), stroops(110_000_000n));
    expect(decision).toEqual({ action: 'sweep', amount: 10_000_000n });
  });
});
