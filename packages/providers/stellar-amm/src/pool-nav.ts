import {
  AppError,
  STROOPS_PER_UNIT,
  err,
  mulDivRoundDown,
  ok,
  type Result,
} from '@yieldrail/core';

/**
 * Pool NAV math — pure, bigint only, every division ROUNDS DOWN so a
 * remainder is never paid out (the pool, not the holder, keeps the dust).
 *
 * NUMERAIRE RULE (explicit, never inferred): a pool holds TWO assets, and
 * summing them into one value is only sound under an explicit rule. The
 * only rule implemented here is the USD-stable PAR assumption:
 *
 *   poolValueMinor = reserveA + reserveB
 *
 * valid ONLY when BOTH assets are USD-denominated stables on the configured
 * allowlist, each assumed convertible 1:1 (at par, no price feed): 1 USDC
 * and 1 USTBL are each exactly one US dollar, so 100 USDC + 100 USTBL is a
 * 200.0000000 USD pool. Any asset outside the allowlist (XLM, a token, an
 * unknown code) makes the sum unknowable here and the function returns
 * VALIDATION — it never guesses a price.
 */

/** How a pool's two reserves are valued into one numeraire. */
export interface NumeraireRule {
  /** Asset codes assumed USD-denominated and convertible 1:1 (at par). */
  readonly usdStableCodes: readonly string[];
}

/** Default rule: the par assumption for well-known USD stables. */
export const USD_STABLE_PAR_NUMERAIRE: NumeraireRule = {
  usdStableCodes: ['USDC', 'USDT', 'USD', 'USTBL'],
};

/** A pool's two reserves with their Horizon asset strings ("XLM" / "CODE:ISSUER"). */
export interface PoolReserves {
  readonly assetA: string;
  readonly reserveA: bigint;
  readonly assetB: string;
  readonly reserveB: bigint;
}

/** Horizon reserve asset string -> asset code ("USDC:GI.." -> "USDC"). */
function assetCode(asset: string): string {
  const [code] = asset.split(':');
  return (code ?? '').toUpperCase();
}

/**
 * The pool's total value in the numeraire, minor units:
 * reserveA + reserveB, ONLY when both assets are on the rule's USD-stable
 * allowlist (see the par assumption in the header). Anything else is
 * VALIDATION — never a guess.
 */
export function poolValueMinor(
  reserves: PoolReserves,
  numeraire: NumeraireRule,
): Result<bigint, AppError> {
  for (const asset of [reserves.assetA, reserves.assetB]) {
    const code = assetCode(asset);
    const allowed = numeraire.usdStableCodes.some(
      (candidate) => candidate.toUpperCase() === code,
    );
    if (code === '' || !allowed) {
      return err(
        new AppError(
          'VALIDATION',
          `Pool asset ${asset} is not a configured USD stable; refusing to value the pool at par`,
        ),
      );
    }
  }
  if (reserves.reserveA < 0n || reserves.reserveB < 0n) {
    return err(new AppError('VALIDATION', 'Pool reserves cannot be negative'));
  }
  return ok(reserves.reserveA + reserves.reserveB);
}

/**
 * Pool NAV per whole share, in numeraire minor units:
 * poolValue × 1e7 ÷ total shares, integer math, round DOWN. This is the
 * `navScaled` shape core's valueAtNav expects (1e7 = par NAV).
 */
export function poolNavPerShare(
  reserves: PoolReserves,
  totalSharesMinor: bigint,
  numeraire: NumeraireRule,
): Result<bigint, AppError> {
  if (totalSharesMinor <= 0n) {
    return err(new AppError('VALIDATION', 'total shares must be > 0'));
  }
  const value = poolValueMinor(reserves, numeraire);
  if (!value.ok) return value;
  return ok(
    mulDivRoundDown(value.value, STROOPS_PER_UNIT, totalSharesMinor).result,
  );
}

/**
 * Value of a share balance at pool state: shares × poolValue ÷ total shares,
 * round DOWN. The division remainder is returned, never lost — the Books
 * side can post it to its rounding account.
 */
export function poolPositionValue(
  sharesMinor: bigint,
  reserves: PoolReserves,
  totalSharesMinor: bigint,
  numeraire: NumeraireRule,
): Result<{ value: bigint; remainder: bigint }, AppError> {
  if (totalSharesMinor <= 0n) {
    return err(new AppError('VALIDATION', 'total shares must be > 0'));
  }
  if (sharesMinor < 0n) {
    return err(new AppError('VALIDATION', 'shares cannot be negative'));
  }
  const value = poolValueMinor(reserves, numeraire);
  if (!value.ok) return value;
  const { result, remainder } = mulDivRoundDown(
    sharesMinor,
    value.value,
    totalSharesMinor,
  );
  return ok({ value: result, remainder });
}
