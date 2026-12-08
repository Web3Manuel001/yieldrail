import { mulDivRoundDown } from '@yieldrail/core';

/**
 * Constant-product swap quote (CAP-38), pure bigint, floor division:
 *
 *   out = floor[ (1 - F) * reserveOut * amountIn
 *                / (reserveIn + amountIn - F * amountIn) ]
 *
 * with F = feeBps / 10000 (Stellar pools charge 30 bps), scaled so every
 * division happens once, in integers, rounded DOWN — the pool, never the
 * trader, keeps the dust.
 */
export function poolSwapOut(
  reserveIn: bigint,
  reserveOut: bigint,
  amountIn: bigint,
  feeBps: bigint,
): bigint {
  if (reserveIn <= 0n || reserveOut <= 0n) {
    throw new RangeError('pool reserves must be > 0');
  }
  if (amountIn <= 0n) throw new RangeError('amountIn must be > 0');
  if (feeBps < 0n || feeBps >= 10_000n) {
    throw new RangeError('feeBps must be in [0, 10000)');
  }
  const oneMinusFee = 10_000n - feeBps;
  const numerator = reserveOut * amountIn * oneMinusFee;
  const denominator = reserveIn * 10_000n + amountIn * oneMinusFee;
  return mulDivRoundDown(numerator, 1n, denominator).result;
}
