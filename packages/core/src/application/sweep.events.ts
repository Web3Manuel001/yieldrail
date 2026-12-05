import type { Stroops } from '../money/money';
import type { Order } from '../flow/orders/order';
import type { DomainEvent } from '../ports/event-bus.port';
import type { SweepRule } from '../flow/sweeps/sweep-rule';
import type { SagaEventDeps } from './order.events';

export interface SweepExecutedPayload {
  readonly ruleId: string;
  readonly investorId: string;
  readonly productId: string;
  readonly orderId: string;
  /** Deterministic tick id; retries of the same tick reuse it. */
  readonly runId: string;
  readonly balanceMinor: string;
  readonly keepIdleMinor: string;
  readonly usdcAmountMinor: string;
}

/**
 * Notify that a rule subscribed its excess. Published once per new order, so
 * a replayed tick does not re-emit; the order row stays the durable record.
 */
export async function publishSweepExecuted(
  deps: SagaEventDeps,
  input: {
    readonly rule: SweepRule;
    readonly order: Order;
    readonly runId: string;
    readonly balanceMinor: Stroops;
  },
): Promise<void> {
  const event: DomainEvent<'sweep.executed', SweepExecutedPayload> = {
    type: 'sweep.executed',
    occurredAt: deps.clock.now().toISOString(),
    payload: {
      ruleId: input.rule.id,
      investorId: input.rule.investorId,
      productId: input.rule.productId,
      orderId: input.order.id,
      runId: input.runId,
      balanceMinor: input.balanceMinor.toString(),
      keepIdleMinor: input.rule.keepIdleMinor.toString(),
      usdcAmountMinor: input.order.usdcAmountMinor.toString(),
    },
  };

  try {
    await deps.events.publish(event);
  } catch {
    // The settled order is the durable record; losing a notification is not.
  }
}
