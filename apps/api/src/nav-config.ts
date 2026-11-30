import {
  AppError,
  err,
  ok,
  parseUnits,
  type ClockPort,
  type NavPort,
  type Result,
} from '@yieldrail/core';
import { createAccrualNavAdapter } from '@yieldrail/nav-mock';

/**
 * Accrual NAV configuration, read once at boot (composition-root concern):
 *
 *   NAV_BASE            NAV at NAV_STARTED_AT, decimal (default 1.0000000)
 *   NAV_ANNUAL_RATE_BPS annual accrual in basis points (default 500 = 5%)
 *   NAV_STARTED_AT      ISO instant accrual begins (default: this container's clock)
 *   NAV_TIME_SCALE      simulated-time multiplier on elapsed ms (default 1;
 *                       the demo sets 86400 so one real second ≈ one day)
 *
 * A blank value means "use the default"; a malformed value fails the boot
 * with VALIDATION rather than silently guessing. The demo sets
 * NAV_STARTED_AT into the past to show accrued yield immediately.
 */
export function resolveNavPort(
  env: Readonly<Record<string, string | undefined>>,
  clock: ClockPort,
): Result<NavPort, AppError> {
  const baseRaw = orDefault(env.NAV_BASE, '1.0000000');
  let base: bigint;
  try {
    base = parseUnits(baseRaw);
  } catch {
    return err(
      new AppError(
        'VALIDATION',
        `NAV_BASE must be a decimal with at most 7 places: ${baseRaw}`,
      ),
    );
  }
  if (base <= 0n) {
    return err(new AppError('VALIDATION', 'NAV_BASE must be positive'));
  }

  const rateRaw = orDefault(env.NAV_ANNUAL_RATE_BPS, '500');
  if (!/^\d{1,12}$/.test(rateRaw)) {
    return err(
      new AppError(
        'VALIDATION',
        'NAV_ANNUAL_RATE_BPS must be a non-negative integer',
      ),
    );
  }

  let startedAt = clock.now();
  const startedAtRaw = env.NAV_STARTED_AT;
  if (startedAtRaw !== undefined && startedAtRaw !== '') {
    const parsed = new Date(startedAtRaw);
    if (Number.isNaN(parsed.getTime())) {
      return err(
        new AppError('VALIDATION', 'NAV_STARTED_AT must be an ISO-8601 timestamp'),
      );
    }
    startedAt = parsed;
  }

  const scaleRaw = orDefault(env.NAV_TIME_SCALE, '1');
  if (!/^\d{1,12}$/.test(scaleRaw) || BigInt(scaleRaw) < 1n) {
    return err(
      new AppError('VALIDATION', 'NAV_TIME_SCALE must be a positive integer'),
    );
  }

  return ok(
    createAccrualNavAdapter({
      baseNavScaled: base,
      annualRateBps: BigInt(rateRaw),
      timeScale: BigInt(scaleRaw),
      startedAt,
      clock,
    }),
  );
}

function orDefault(value: string | undefined, fallback: string): string {
  return value === undefined || value === '' ? fallback : value;
}
