import type { InvestorLookupPort } from '../../ports/investor-lookup.port';
import type { PolicyPort } from '../../ports/policy.port';
import type { SweepRuleRepositoryPort } from '../../ports/sweep-rule.repository.port';
import { AppError } from '../../shared/errors';
import { err, type Result } from '../../shared/result';
import { sweepThresholds, type SweepRule } from '../sweeps/sweep-rule';

export interface CreateSweepRuleInput {
  readonly investorId: string;
  readonly productId: string;
  readonly keepIdleMinor: bigint;
  readonly minSweepMinor?: bigint;
  readonly enabled: boolean;
}

export interface CreateSweepRuleDeps {
  readonly rules: SweepRuleRepositoryPort;
  readonly investorLookup: InvestorLookupPort;
  readonly policy: PolicyPort;
}

/**
 * Register (or update) the auto-sweep rule for one investor and product.
 * The investor and the product must exist; whether the pairing is eligible
 * is checked later, when a sweep actually subscribes.
 */
export class CreateSweepRule {
  constructor(private readonly deps: CreateSweepRuleDeps) {}

  async execute(
    input: CreateSweepRuleInput,
  ): Promise<Result<SweepRule, AppError>> {
    const investor = await this.deps.investorLookup.findById(input.investorId);
    if (!investor.ok) return investor;
    if (investor.value === null) {
      return err(
        new AppError('NOT_FOUND', `Investor not found: ${input.investorId}`),
      );
    }

    const policy = await this.deps.policy.getPolicy(input.productId);
    if (!policy.ok) return policy;

    const thresholds = sweepThresholds(
      input.keepIdleMinor,
      input.minSweepMinor,
    );
    if (!thresholds.ok) return thresholds;

    return await this.deps.rules.save({
      investorId: investor.value.id,
      productId: policy.value.productId,
      keepIdleMinor: thresholds.value.keepIdleMinor,
      minSweepMinor: thresholds.value.minSweepMinor,
      enabled: input.enabled,
    });
  }
}
