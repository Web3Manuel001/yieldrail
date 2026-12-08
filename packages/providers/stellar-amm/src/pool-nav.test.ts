import { parseUnits } from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import {
  USD_STABLE_PAR_NUMERAIRE,
  poolNavPerShare,
  poolPositionValue,
  poolValueMinor,
  type PoolReserves,
} from './pool-nav';

const USDC = 'USDC:GUSDCISSUER';
const USTBL = 'USTBL:GUSTBLISSUER';
const XLM = 'XLM';
const NUMERAIRE = USD_STABLE_PAR_NUMERAIRE;

/** A 100 USDC / 100 USTBL pool: par-summed value 200.0000000 USD. */
function usdPair(): PoolReserves {
  return {
    assetA: USDC,
    reserveA: parseUnits('100'),
    assetB: USTBL,
    reserveB: parseUnits('100'),
  };
}

describe('poolValueMinor (explicit numeraire: USD-stable par)', () => {
  it('sums both reserves only under the par assumption', () => {
    const value = poolValueMinor(usdPair(), NUMERAIRE);
    if (!value.ok) throw value.error;
    expect(value.value).toBe(parseUnits('200'));
  });

  it('rejects a non-USD pair with VALIDATION, never a guess', () => {
    // XLM is not a USD stable: its price is unknown to this rule.
    const xlmPair: PoolReserves = {
      assetA: XLM,
      reserveA: parseUnits('100'),
      assetB: USDC,
      reserveB: parseUnits('100'),
    };
    const value = poolValueMinor(xlmPair, NUMERAIRE);
    expect(value.ok).toBe(false);
    if (value.ok) throw new Error('expected a failure');
    expect(value.error.code).toBe('VALIDATION');
    expect(value.error.message).toContain(XLM);

    // One bad leg poisons the sum too.
    const halfBad: PoolReserves = { ...usdPair(), assetB: 'AQUA:GAQUAISSUER' };
    const rejected = poolValueMinor(halfBad, NUMERAIRE);
    expect(rejected.ok).toBe(false);
    if (rejected.ok) throw new Error('expected a failure');
    expect(rejected.error.code).toBe('VALIDATION');
  });
});

describe('poolNavPerShare (poolValue × 1e7 ÷ total shares, round DOWN)', () => {
  it('floors a fractional NAV instead of rounding up', () => {
    // 100 + 100 = 200 over 3 shares = 66.6666666... -> 66.6666666
    const nav = poolNavPerShare(usdPair(), parseUnits('3'), NUMERAIRE);
    if (!nav.ok) throw nav.error;
    expect(nav.value).toBe(parseUnits('66.6666666'));
    expect(nav.value).toBeLessThan(parseUnits('66.6666667'));
  });

  it('returns the exact NAV when the division is clean', () => {
    // 200 over 25 shares = 8.0000000 per share.
    const nav = poolNavPerShare(usdPair(), parseUnits('25'), NUMERAIRE);
    if (!nav.ok) throw nav.error;
    expect(nav.value).toBe(parseUnits('8'));
  });

  it('rejects a pool with no shares or a non-USD asset', () => {
    const noShares = poolNavPerShare(usdPair(), 0n, NUMERAIRE);
    expect(noShares.ok).toBe(false);
    if (noShares.ok) throw new Error('expected a failure');
    expect(noShares.error.code).toBe('VALIDATION');

    const xlm = poolNavPerShare(
      { ...usdPair(), assetA: XLM },
      parseUnits('40'),
      NUMERAIRE,
    );
    expect(xlm.ok).toBe(false);
    if (xlm.ok) throw new Error('expected a failure');
    expect(xlm.error.code).toBe('VALIDATION');
  });
});

describe('poolPositionValue (shares × poolValue ÷ total, round DOWN)', () => {
  it('values BOTH reserves: 100 USDC / 100 USTBL, 40 shares, 3 held = 15.0, not 7.5', () => {
    const result = poolPositionValue(
      parseUnits('3'),
      usdPair(),
      parseUnits('40'),
      NUMERAIRE,
    );
    if (!result.ok) throw result.error;
    // Par-summed pool value 200 × 3/40 = 15.0000000 — counting only
    // reserve A would wrongly report 7.5.
    expect(result.value.value).toBe(parseUnits('15'));
    expect(result.value.value).not.toBe(parseUnits('7.5'));
    expect(result.value.remainder).toBe(0n);
  });

  it('values a position exactly and returns the division remainder', () => {
    // 3 of 40 shares against a 101.0000001 + 100 pool:
    //   30_000_000 × 2_010_000_001 ÷ 400_000_000
    //   = 150_750_000 with remainder 30_000_000 (never paid out).
    const result = poolPositionValue(
      parseUnits('3'),
      { ...usdPair(), reserveA: parseUnits('101.0000001') },
      parseUnits('40'),
      NUMERAIRE,
    );
    if (!result.ok) throw result.error;
    expect(result.value.value).toBe(150_750_000n);
    expect(result.value.remainder).toBe(30_000_000n);
    // The remainder is what was dropped by rounding down:
    expect(result.value.value * parseUnits('40') + result.value.remainder).toBe(
      parseUnits('3') * parseUnits('201.0000001'),
    );
  });

  it('never rounds a position value up', () => {
    // 1 of 3 shares against a 10 + 10 pool = 6.6666666... -> 6.6666666.
    const result = poolPositionValue(
      parseUnits('1'),
      {
        ...usdPair(),
        reserveA: parseUnits('10'),
        reserveB: parseUnits('10'),
      },
      parseUnits('3'),
      NUMERAIRE,
    );
    if (!result.ok) throw result.error;
    expect(result.value.value).toBe(parseUnits('6.6666666'));
    expect(result.value.remainder).toBeGreaterThan(0n);
    expect(result.value.value).toBeLessThan(parseUnits('6.6666667'));
  });

  it('rejects invalid pool state and non-USD-stable pools with VALIDATION', () => {
    const noShares = poolPositionValue(
      parseUnits('1'),
      usdPair(),
      0n,
      NUMERAIRE,
    );
    expect(noShares.ok).toBe(false);
    if (noShares.ok) throw new Error('expected a failure');
    expect(noShares.error.code).toBe('VALIDATION');

    const negative = poolPositionValue(
      -1n,
      usdPair(),
      parseUnits('3'),
      NUMERAIRE,
    );
    expect(negative.ok).toBe(false);
    if (negative.ok) throw new Error('expected a failure');
    expect(negative.error.code).toBe('VALIDATION');

    // The non-USD pair is rejected here too — never valued at par.
    const xlmPair = poolPositionValue(
      parseUnits('3'),
      {
        assetA: XLM,
        reserveA: parseUnits('100'),
        assetB: USDC,
        reserveB: parseUnits('100'),
      },
      parseUnits('40'),
      NUMERAIRE,
    );
    expect(xlmPair.ok).toBe(false);
    if (xlmPair.ok) throw new Error('expected a failure');
    expect(xlmPair.error.code).toBe('VALIDATION');
  });
});
