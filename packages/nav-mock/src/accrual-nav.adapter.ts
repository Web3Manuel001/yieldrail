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
  /**
   * Simulated-time multiplier applied to elapsed ms (86400 = one real
   * second per simulated day). Must be >= 1; defaults to 1 (real time).
   */
  readonly timeScale?: bigint;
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
 * (base, rate, elapsed, scale) — the same inputs always produce the same NAV:
 *
 *   nav = base * (1 + annualRateBps * elapsedMs * timeScale / (365 * 10000 * 86_400_000))
 *       = base + floor(base * annualRateBps * elapsedMs * timeScale / (365 * 10000 * 86_400_000))
 *
 * This is the scaled form `base * (1e7 + growthScaled) / 1e7` with the 1e7
 * cancelling exactly; computing `base + growth` keeps each division integer
 * and exact per stroop of principal. Because floor() is non-decreasing,
 * more elapsed time can never lower the NAV.
 *
 * `timeScale` (default 1) multiplies the elapsed milliseconds before the
 * single rounding step: a demo can set 86400 so one real second counts as
 * one simulated day. It is a pure input like the others — no wall clock,
 * same determinism — and production keeps the default of 1.
 */
export function createAccrualNavAdapter(options: AccrualNavOptions): NavPort {
  const base = options.baseNavScaled ?? STROOPS_PER_UNIT;
  const annualRateBps = options.annualRateBps ?? DEFAULT_ANNUAL_RATE_BPS;
  const timeScale = options.timeScale ?? 1n;
  if (base <= 0n) throw new RangeError('baseNavScaled must be positive');
  if (annualRateBps < 0n) throw new RangeError('annualRateBps must be >= 0');
  if (timeScale < 1n) throw new RangeError('timeScale must be >= 1');

  const startedAtMs = options.startedAt.getTime();
  if (!Number.isFinite(startedAtMs)) {
    throw new RangeError('startedAt must be a valid Date');
  }
  const startedAt = BigInt(startedAtMs);
  const { clock } = options;

  return {
    async getNav(productId: string): Promise<Result<bigint, AppError>> {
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
        annualRateBps * elapsedMs * timeScale,
        BPS_PER_UNIT * MS_PER_YEAR,
      ).result;
      return ok(base + growth);
    },
  };
}
