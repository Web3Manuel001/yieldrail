import { stroops, type Stroops } from '../../money/money';
import { AppError } from '../../shared/errors';
import { err, ok, type Result } from '../../shared/result';

/** Default dust floor: sweep only when the excess is at least 1 USDC. */
export const DEFAULT_MIN_SWEEP_MINOR = 10_000_000n;

export interface SweepRule {
  readonly id: string;
  readonly investorId: string;
  readonly productId: string;
  /** Amount to KEEP idle (liquid); any balance above this may be swept. */
  readonly keepIdleMinor: Stroops;
  /** Excesses below this are skipped as dust instead of creating an order. */
  readonly minSweepMinor: Stroops;
  readonly enabled: boolean;
}

/** Raw fields for a rule; the repository supplies the generated id. */
export interface SweepRuleFields {
  readonly id: string;
  readonly investorId: string;
  readonly productId: string;
  readonly keepIdleMinor: bigint;
  readonly minSweepMinor?: bigint;
  readonly enabled: boolean;
}

export interface SweepThresholds {
  readonly keepIdleMinor: Stroops;
  readonly minSweepMinor: Stroops;
}

/** Validate and normalise a rule's money fields. bigint only, no rounding. */
export function sweepThresholds(
  keepIdleMinor: bigint,
  minSweepMinor?: bigint,
): Result<SweepThresholds, AppError> {
  if (keepIdleMinor < 0n) {
    return err(new AppError('VALIDATION', 'keepIdleMinor cannot be negative'));
  }

  const minSweep = minSweepMinor ?? DEFAULT_MIN_SWEEP_MINOR;
  if (minSweep <= 0n) {
    return err(new AppError('VALIDATION', 'minSweepMinor must be positive'));
  }

  return ok({
    keepIdleMinor: stroops(keepIdleMinor),
    minSweepMinor: stroops(minSweep),
  });
}

/** Build the frozen domain entity, rejecting blank ids and bad amounts. */
export function createSweepRule(
  fields: SweepRuleFields,
): Result<SweepRule, AppError> {
  const id = fields.id.trim();
  if (id === '') {
    return err(new AppError('VALIDATION', 'Sweep rule id is required'));
  }

  const investorId = fields.investorId.trim();
  if (investorId === '') {
    return err(new AppError('VALIDATION', 'Investor id is required'));
  }

  const productId = fields.productId.trim();
  if (productId === '') {
    return err(new AppError('VALIDATION', 'Product id is required'));
  }

  const thresholds = sweepThresholds(fields.keepIdleMinor, fields.minSweepMinor);
  if (!thresholds.ok) return thresholds;

  return ok(
    Object.freeze({
      id,
      investorId,
      productId,
      keepIdleMinor: thresholds.value.keepIdleMinor,
      minSweepMinor: thresholds.value.minSweepMinor,
      enabled: fields.enabled,
    }),
  );
}

export type SweepDecision =
  | { readonly action: 'sweep'; readonly amount: Stroops }
  | { readonly action: 'skip'; readonly reason: 'below-threshold' | 'dust' };

/**
 * Decide what a rule should do with an observed balance. The excess is exact
 * bigint subtraction (never more than the observed balance): at or below the
 * idle floor there is nothing to sweep, and a sub-minimum excess is dust.
 */
export function decideSweep(rule: SweepRule, balance: Stroops): SweepDecision {
  const excess = balance - rule.keepIdleMinor;
  if (excess <= 0n) return { action: 'skip', reason: 'below-threshold' };
  if (excess < rule.minSweepMinor) return { action: 'skip', reason: 'dust' };
  return { action: 'sweep', amount: stroops(excess) };
}
