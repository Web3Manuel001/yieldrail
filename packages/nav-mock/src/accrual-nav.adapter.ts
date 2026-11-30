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

const MS_PER_YEAR = 365n * 86_400_000n;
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
 * rate continuously over elapsed time (sub-day precision, so a live demo
 * can watch the value tick up between polls). Integer math only, with a
 * single rounding step via `mulDivRoundDown` (round DOWN, so the fund never
 * overstates its NAV), and the result is a pure function of
 * (base, rate, elapsed) — the same inputs always produce the same NAV:
 *
 *   nav = base * (1 + annualRateBps * elapsedMs / (365 * 10000 * 86_400_000))
 *       = base + floor(base * annualRateBps * elapsedMs / (365 * 10000 * 86_400_000))
 *
 * This is the scaled form `base * (1e7 + growthScaled) / 1e7` with the 1e7
 * cancelling exactly; computing `base + growth` keeps each division integer
 * and exact per stroop of principal. Because floor() is non-decreasing,
 * more elapsed time can never lower the NAV.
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

      // A clock before startedAt accrues nothing.
      const now = BigInt(nowMs);
      const elapsedMs = now > startedAt ? now - startedAt : 0n;

      const growth = mulDivRoundDown(
        base,
        annualRateBps * elapsedMs,
        BPS_PER_UNIT * MS_PER_YEAR,
      ).result;
      return ok(base + growth);
    },
  };
}
