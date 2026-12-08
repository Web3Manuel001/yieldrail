import type { Stroops } from '../money/money';
import type { AppError } from '../shared/errors';
import type { Result } from '../shared/result';
import type { SweepRule } from '../flow/sweeps/sweep-rule';

/** Everything needed to store a rule; the id and timestamps are generated. */
export interface SaveSweepRuleInput {
  readonly investorId: string;
  readonly productId: string;
  readonly keepIdleMinor: Stroops;
  readonly minSweepMinor: Stroops;
  readonly enabled: boolean;
}

/** Persistence boundary for sweep rules. */
export interface SweepRuleRepositoryPort {
  /**
   * Create the rule for (investorId, productId), or update that rule in place
   * when one already exists. The stored id stays stable across updates.
   */
  save(input: SaveSweepRuleInput): Promise<Result<SweepRule, AppError>>;

  listByInvestor(investorId: string): Promise<Result<SweepRule[], AppError>>;

  /** Every rule, enabled or not; the use-case decides what to skip. */
  list(): Promise<Result<SweepRule[], AppError>>;
}
