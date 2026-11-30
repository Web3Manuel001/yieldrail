import {
  AppError,
  STROOPS_PER_UNIT,
  mulDivRoundDown,
  err,
  ok,
  type ClockPort,
  type NavPort,
  type Result,
} from '@yieldrail/core';

const MS_PER_DAY = 86_400_000n;
const DAYS_PER_YEAR = 365n;
const BPS_PER_UNIT = 10_000n;
const DEFAULT_ANNUAL_RATE_BPS = 500n;

export interface AccrualNavOptions {
  /** NAV at `startedAt`, scaled by STROOPS_PER_UNIT. Defaults to 1.0000000. */
  readonly baseNavScaled?: bigint;
  /** Annual accrual in basis points (500 = 5.00%). Defaults to 500. */
  readonly annualRateBps?: bigint;
  /** Instant accrual begins; elapsed time is measured from here. */
  readonly startedAt: Date;
  /** Injected time source — this adapter never reads the wall clock. */
  readonly clock: ClockPort;
}

/**
 * Deterministic accrual NAV: the price grows from a base at a fixed annual
 * rate, accrued over whole elapsed days. Integer math only, with a single
 * rounding step via `mulDivRoundDown` (round DOWN, so the fund never
 * overstates its NAV), and the result is a pure function of
 * (base, rate, elapsed days) — the same inputs always produce the same NAV:
 *
 *   nav = base * (1 + annualRateBps * elapsedDays / (365 * 10000))
 *       = base + floor(base * annualRateBps * elapsedDays / (365 * 10000))
 *
 * This is the scaled form `base * (1e7 + growthScaled) / 1e7` with the 1e7
 * cancelling exactly; computing `base + growth` keeps each division integer
 * and exact per stroop of principal. Because floor() is non-decreasing,
 * more elapsed days can never lower the NAV.
 */
export function createAccrualNavAdapter(options: AccrualNavOptions): NavPort {
  const base = options.baseNavScaled ?? STROOPS_PER_UNIT;
  const annualRateBps = options.annualRateBps ?? DEFAULT_ANNUAL_RATE_BPS;
  if (base <= 0n) throw new RangeError('baseNavScaled must be positive');
  if (annualRateBps < 0n) throw new RangeError('annualRateBps must be >= 0');

  const startedAtMs = options.startedAt.getTime();
  if (!Number.isFinite(startedAtMs)) {
    throw new RangeError('startedAt must be a valid Date');
  }
  const startedAt = BigInt(startedAtMs);
  const { clock } = options;

  return {
    getNav(productId: string): Result<bigint, AppError> {
      const id = productId.trim();
      if (id === '') {
        return err(new AppError('VALIDATION', 'Product id is required'));
      }

      const nowMs = clock.now().getTime();
      if (!Number.isFinite(nowMs)) {
        return err(new AppError('INTERNAL', 'Clock returned an invalid time'));
      }

      // A clock before startedAt accrues nothing; days are whole (floored).
      const now = BigInt(nowMs);
      const elapsed = now > startedAt ? now - startedAt : 0n;
      const elapsedDays = elapsed / MS_PER_DAY;

      const growth = mulDivRoundDown(
        base,
        annualRateBps * elapsedDays,
        DAYS_PER_YEAR * BPS_PER_UNIT,
      ).result;
      return ok(base + growth);
    },
  };
}
