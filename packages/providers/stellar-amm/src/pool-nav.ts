import { STROOPS_PER_UNIT, mulDivRoundDown } from '@yieldrail/core';

/**
 * Pool NAV math — pure, bigint only, every division ROUNDS DOWN so a
 * remainder is never paid out (the pool, not the holder, keeps the dust).
 *
 * `reservesMinor` is the pool reserve denominated in the NAV asset: the
 * pool's asset A (CAP-38 sorted order — the asset this provider invests).
 */

/**
 * Pool NAV per whole share, in minor units of the NAV asset:
 * reserves × 1e7 ÷ total shares, integer math, round DOWN. This is the
 * `navScaled` shape core's valueAtNav expects (1e7 = par NAV).
 */
export function poolNavPerShare(
  reservesMinor: bigint,
  totalSharesMinor: bigint,
): bigint {
  if (totalSharesMinor <= 0n) throw new RangeError('total shares must be > 0');
  if (reservesMinor < 0n) throw new RangeError('reserves cannot be negative');
  return mulDivRoundDown(reservesMinor, STROOPS_PER_UNIT, totalSharesMinor)
    .result;
}

/**
 * Value of a share balance at pool state: shares × reserves ÷ total shares,
 * round DOWN. The division remainder is returned, never lost — the Books
 * side can post it to its rounding account.
 */
export function poolPositionValue(
  sharesMinor: bigint,
  reservesMinor: bigint,
  totalSharesMinor: bigint,
): { value: bigint; remainder: bigint } {
  if (totalSharesMinor <= 0n) throw new RangeError('total shares must be > 0');
  if (sharesMinor < 0n) throw new RangeError('shares cannot be negative');
  if (reservesMinor < 0n) throw new RangeError('reserves cannot be negative');
  const { result, remainder } = mulDivRoundDown(
    sharesMinor,
    reservesMinor,
    totalSharesMinor,
  );
  return { value: result, remainder };
}
