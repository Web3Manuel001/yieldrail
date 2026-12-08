import type { Stroops } from '../../money/money';
import type { ChainPort } from '../../ports/chain.port';
import type { ClockPort } from '../../ports/clock.port';
import type { EventBusPort } from '../../ports/event-bus.port';
import type { InvestorLookupPort } from '../../ports/investor-lookup.port';
import type { OrderRepositoryPort } from '../../ports/order.repository.port';
import type { SweepRuleRepositoryPort } from '../../ports/sweep-rule.repository.port';
import { AppError } from '../../shared/errors';
import { err, ok, type Result } from '../../shared/result';
import { decideSweep, type SweepRule } from '../sweeps/sweep-rule';
import type { SubscribeOrder } from './subscribe.order';
import { publishSweepExecuted, type SweepExecutedPayload } from '../events/sweep.events';

export type { SweepExecutedPayload };

export interface RunSweepInput {
  /**
   * Deterministic tick id (the cron tick's ISO timestamp). The same tick
   * reuses the same order idempotency key, so a retry never double-subscribes.
   */
  readonly runId: string;
}

export type SweepOutcome =
  | {
      readonly ruleId: string;
      readonly status: 'subscribed';
      readonly orderId: string;
      /** True when this tick's order already existed (replay, no re-publish). */
      readonly replayed: boolean;
      readonly balanceMinor: Stroops;
      readonly usdcAmountMinor: Stroops;
    }
  | {
      readonly ruleId: string;
      readonly status: 'skipped';
      readonly reason: 'disabled' | 'below-threshold' | 'dust';
    }
  | {
      readonly ruleId: string;
      readonly status: 'failed';
      readonly code: string;
      readonly message: string;
    };

export interface RunSweepResult {
  readonly outcomes: readonly SweepOutcome[];
}

export interface RunSweepDeps {
  readonly rules: SweepRuleRepositoryPort;
  readonly investorLookup: InvestorLookupPort;
  readonly orders: OrderRepositoryPort;
  readonly subscribe: SubscribeOrder;
  readonly chain: ChainPort;
  readonly events: EventBusPort;
  readonly clock: ClockPort;
}

function skipped(
  rule: SweepRule,
  reason: 'disabled' | 'below-threshold' | 'dust',
): SweepOutcome {
  return { ruleId: rule.id, status: 'skipped', reason };
}

function failed(rule: SweepRule, error: AppError): SweepOutcome {
  return { ruleId: rule.id, status: 'failed', code: error.code, message: error.message };
}

/**
 * Sweep use-case: for each enabled rule, read the investor's on-chain USDC
 * balance and subscribe the excess above the idle floor through the existing
 * SubscribeOrder use-case. One rule's failure is recorded and skipped; it
 * never aborts the rest of the tick.
 */
export class RunSweep {
  constructor(private readonly deps: RunSweepDeps) {}

  async execute(
    input: RunSweepInput,
  ): Promise<Result<RunSweepResult, AppError>> {
    if (input.runId.trim() === '') {
      return err(new AppError('VALIDATION', 'runId is required'));
    }

    const rules = await this.deps.rules.list();
    if (!rules.ok) return rules;

    const outcomes: SweepOutcome[] = [];
    for (const rule of rules.value) {
      outcomes.push(await this.sweepOne(rule, input.runId));
    }

    return ok({ outcomes });
  }

  private async sweepOne(
    rule: SweepRule,
    runId: string,
  ): Promise<SweepOutcome> {
    if (!rule.enabled) return skipped(rule, 'disabled');

    const investor = await this.deps.investorLookup.findById(rule.investorId);
    if (!investor.ok) return failed(rule, investor.error);
    if (investor.value === null) {
      return failed(
        rule,
        new AppError('NOT_FOUND', `Investor not found: ${rule.investorId}`),
      );
    }

    const balance = await this.deps.chain.getBalance(
      investor.value.walletAddress,
      'USDC',
    );
    if (!balance.ok) return failed(rule, balance.error);

    const decision = decideSweep(rule, balance.value);
    if (decision.action === 'skip') return skipped(rule, decision.reason);

    const idempotencyKey = `sweep:${rule.id}:${runId}`;
    const existing = await this.deps.orders.findByIdempotencyKey(idempotencyKey);
    if (!existing.ok) return failed(rule, existing.error);
    const replayed = existing.value !== null;

    const subscribed = await this.deps.subscribe.execute({
      idempotencyKey,
      investorId: rule.investorId,
      productId: rule.productId,
      usdcAmountMinor: decision.amount,
    });
    if (!subscribed.ok) return failed(rule, subscribed.error);

    const order = subscribed.value.order;
    if (!replayed) {
      await publishSweepExecuted(
        { events: this.deps.events, clock: this.deps.clock },
        { rule, order, runId, balanceMinor: balance.value },
      );
    }

    return {
      ruleId: rule.id,
      status: 'subscribed',
      orderId: order.id,
      replayed,
      balanceMinor: balance.value,
      usdcAmountMinor: decision.amount,
    };
  }
}
