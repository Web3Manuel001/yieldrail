import type { Order } from '../orders/order';
import { AppError } from '../shared/errors';
import { err, type Result } from '../shared/result';
import { publishFailure, publishReconBreak } from './order.events';
import type { SubscribeOrderDeps } from './subscribe.order';
import { legMemo } from './subscribe.saga.leg';

const USDC = 'USDC';

/** Mark a subscription FAILED and notify; nothing has to be returned. */
export async function fail(
  deps: SubscribeOrderDeps,
  order: Order,
  cause: AppError,
): Promise<Result<Order, AppError>> {
  const failed = deps.orders.updateStatus(order.id, 'FAILED');
  if (!failed.ok) return failed;

  await publishFailure(deps, failed.value, 'FAILED', cause);
  return err(cause);
}

/**
 * Compensate a failed mint by returning the collected USDC. A failed return
 * moves the order to SUSPENSE so reconciliation resolves it manually.
 */
export async function refund(
  deps: SubscribeOrderDeps,
  order: Order,
  wallet: string,
  cause: AppError,
): Promise<Result<Order, AppError>> {
  const refunded = await deps.chain.submitPayment(
    deps.issuerAddress,
    wallet,
    USDC,
    order.usdcAmountMinor,
    legMemo(order.id, 'refund'),
  );

  if (refunded.ok) {
    const updated = deps.orders.updateStatus(order.id, 'REFUNDED', {
      refundTxHash: refunded.value,
    });
    if (!updated.ok) return updated;

    await publishFailure(deps, updated.value, 'REFUNDED', cause);
    return err(cause);
  }

  const suspended = deps.orders.updateStatus(order.id, 'SUSPENSE');
  if (!suspended.ok) return suspended;

  await publishReconBreak(deps, suspended.value, cause);
  return err(
    new AppError(
      'CHAIN',
      'Mint failed and the USDC refund could not be submitted',
      refunded.error,
    ),
  );
}
