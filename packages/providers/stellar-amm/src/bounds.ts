import { formatUnits, mulDivRoundDown, stroops } from '@yieldrail/core';

/**
 * Slippage bounds for liquidity_pool_deposit / liquidity_pool_withdraw —
 * pure bigint math, no floats. Tolerances are basis points applied with
 * integer arithmetic; every rounding step rounds DOWN (money never rounds
 * into the trader's favour).
 *
 * The pool's price is depositA/depositB per the CAP-38 XDR comment
 * ("minimum depositA/depositB"), i.e. reserveA ÷ reserveB.
 */

export interface PoolState {
  /** Horizon asset string of the pool's asset A (CAP-38 sorted order). */
  readonly assetA: string;
  /** Horizon asset string of the pool's asset B. */
  readonly assetB: string;
  /** Reserve of the pool's asset A (CAP-38 sorted order), minor units. */
  readonly reserveA: bigint;
  /** Reserve of the pool's asset B, minor units. */
  readonly reserveB: bigint;
  /** Total LP shares outstanding, minor units. */
  readonly totalShares: bigint;
}

export interface DepositBounds {
  readonly maxAmountA: bigint;
  readonly maxAmountB: bigint;
  /** 7-decimal decimal string, lower slippage bound on amountA/amountB. */
  readonly minPrice: string;
  /** 7-decimal decimal string, upper slippage bound on amountA/amountB. */
  readonly maxPrice: string;
}

export interface WithdrawBounds {
  readonly minAmountA: bigint;
  readonly minAmountB: bigint;
}

/** amount × (10000 ± bps) / 10000, integer math, round DOWN. */
export function applyBps(
  amount: bigint,
  bps: bigint,
  direction: 'up' | 'down',
): bigint {
  if (amount < 0n) throw new RangeError('amount cannot be negative');
  if (bps < 0n) throw new RangeError('bps cannot be negative');
  if (direction === 'down') {
    if (bps > 10_000n) throw new RangeError('bps must be <= 10000');
    return mulDivRoundDown(amount, 10_000n - bps, 10_000n).result;
  }
  return mulDivRoundDown(amount, 10_000n + bps, 10_000n).result;
}

/** Floor(price) at 7 decimals, or RangeError below chain precision. */
function priceScaled(reserveA: bigint, reserveB: bigint): bigint {
  const scaled = (reserveA * 10_000_000n) / reserveB;
  if (scaled <= 0n) {
    throw new RangeError('pool price is below 1e-7 precision');
  }
  return scaled;
}

/**
 * Deposit bounds for investing `amountMinor` of asset A: pay at most that
 * much A, at most the proportional B (plus tolerance headroom), at the
 * current pool price within ±toleranceBps.
 */
export function depositBounds(
  state: PoolState,
  amountMinor: bigint,
  toleranceBps: bigint,
): DepositBounds {
  if (amountMinor <= 0n) throw new RangeError('amount must be > 0');
  if (state.reserveA <= 0n || state.reserveB <= 0n) {
    throw new RangeError('pool reserves must be > 0');
  }
  const price = priceScaled(state.reserveA, state.reserveB);
  const proportionalB = mulDivRoundDown(
    amountMinor,
    state.reserveB,
    state.reserveA,
  ).result;
  return {
    maxAmountA: amountMinor,
    maxAmountB: applyBps(proportionalB, toleranceBps, 'up'),
    minPrice: formatUnits(stroops(applyBps(price, toleranceBps, 'down'))),
    maxPrice: formatUnits(stroops(applyBps(price, toleranceBps, 'up'))),
  };
}

/**
 * Withdraw bounds for burning `sharesMinor` LP shares: receive at least the
 * proportional share of each reserve, less ±toleranceBps of slippage.
 */
export function withdrawBounds(
  state: PoolState,
  sharesMinor: bigint,
  toleranceBps: bigint,
): WithdrawBounds {
  if (sharesMinor <= 0n) throw new RangeError('shares must be > 0');
  if (state.totalShares <= 0n) throw new RangeError('total shares must be > 0');
  const grossA = mulDivRoundDown(sharesMinor, state.reserveA, state.totalShares)
    .result;
  const grossB = mulDivRoundDown(sharesMinor, state.reserveB, state.totalShares)
    .result;
  return {
    minAmountA: applyBps(grossA, toleranceBps, 'down'),
    minAmountB: applyBps(grossB, toleranceBps, 'down'),
  };
}
