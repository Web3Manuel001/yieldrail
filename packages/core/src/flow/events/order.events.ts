import type { Order, OrderKind } from '../orders/order';
import type { ClockPort } from '../../ports/clock.port';
import type { DomainEvent, EventBusPort } from '../../ports/event-bus.port';
import type { AppError } from '../../shared/errors';

/** Minimal dependencies needed to publish saga outcome events. */
export interface SagaEventDeps {
  readonly events: EventBusPort;
  readonly clock: ClockPort;
}

export interface OrderSettledPayload {
  readonly kind: OrderKind;
  readonly orderId: string;
  readonly investorId: string;
  readonly productId: string;
  readonly usdcAmountMinor: string;
  readonly sharesMinor: string;
  readonly navScaled: string;
  readonly collectTxHash: string;
  readonly mintTxHash: string;
  readonly burnTxHash: string;
  readonly payoutTxHash: string;
}

export interface OrderFailedPayload {
  readonly orderId: string;
  readonly investorId: string;
  readonly productId: string;
  readonly status: 'FAILED' | 'REFUNDED';
  readonly code: string;
  readonly message: string;
}

export interface ReconBreakPayload {
  readonly orderId: string;
  readonly investorId: string;
  readonly usdcAmountMinor: string;
  readonly message: string;
}

export async function publishFailure(
  deps: SagaEventDeps,
  order: Order,
  status: 'FAILED' | 'REFUNDED',
  cause: AppError,
): Promise<void> {
  const event: DomainEvent<'order.failed', OrderFailedPayload> = {
    type: 'order.failed',
    occurredAt: deps.clock.now().toISOString(),
    payload: {
      orderId: order.id,
      investorId: order.investorId,
      productId: order.productId,
      status,
      code: cause.code,
      message: cause.message,
    },
  };

  try {
    await deps.events.publish(event);
  } catch {
    // The outcome is persisted; losing the notification must not change it.
  }
}

export async function publishReconBreak(
  deps: SagaEventDeps,
  order: Order,
  cause: AppError,
): Promise<void> {
  const event: DomainEvent<'recon.break', ReconBreakPayload> = {
    type: 'recon.break',
    occurredAt: deps.clock.now().toISOString(),
    payload: {
      orderId: order.id,
      investorId: order.investorId,
      usdcAmountMinor: order.usdcAmountMinor.toString(),
      message: cause.message,
    },
  };

  try {
    await deps.events.publish(event);
  } catch {
    // The SUSPENSE row is the durable reconciliation signal.
  }
}
