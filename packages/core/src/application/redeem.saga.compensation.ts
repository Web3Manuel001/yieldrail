import type { Order } from '../orders/order';
import { AppError } from '../shared/errors';
import { err, type Result } from '../shared/result';
import { publishFailure, publishReconBreak } from './order.events';
import type { RedeemOrderDeps } from './redeem.order';
import { legMemo } from './subscribe.saga.leg';

const USTBL = 'USTBL';

/** Mark a redemption FAILED and notify; nothing has to be returned. */
export async function fail(
  deps: RedeemOrderDeps,
  order: Order,
  cause: AppError,
): Promise<Result<Order, AppError>> {
  const failed = deps.orders.updateStatus(order.id, 'FAILED');
  if (!failed.ok) return failed;

  await publishFailure(deps, failed.value, 'FAILED', cause);
  return err(cause);
}

/**
 * Compensate a failed payout by returning the burned USTBL. A failed return
 * moves the order to SUSPENSE so reconciliation resolves it manually.
 */
export async function returnUstbl(
  deps: RedeemOrderDeps,
  order: Order,
  wallet: string,
  cause: AppError,
): Promise<Result<Order, AppError>> {
  const returned = await deps.chain.submitPayment(
    deps.issuerAddress,
    wallet,
    USTBL,
    order.sharesMinor,
    legMemo(order.id, 'return'),
  );

  if (returned.ok) {
    const updated = deps.orders.updateStatus(order.id, 'REFUNDED', {
      refundTxHash: returned.value,
    });
    if (!updated.ok) return updated;

    await publishFailure(deps, updated.value, 'REFUNDED', cause);
    return err(cause);
  }

  const suspended = deps.orders.updateStatus(order.id, 'SUSPENSE');
  if (!suspended.ok) return suspended;

  await publishReconBreak(deps, suspended.value, returned.error);
  return err(
    new AppError(
      'CHAIN',
      'Payout failed and the USTBL return could not be submitted',
      returned.error,
    ),
  );
}
