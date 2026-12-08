import type { Order } from '../orders/order';
import { AppError } from '../../shared/errors';
import { err, type Result } from '../../shared/result';
import { publishFailure, publishReconBreak } from '../events/order.events';
import type { RedeemOrderDeps } from '../use-cases/redeem.order';
import { resolveLegErrorOutcome } from './leg-outcome';
import { legMemo } from './subscribe.saga.leg';

const USTBL = 'USTBL';

/** Mark a redemption FAILED and notify; nothing has to be returned. */
export async function fail(
  deps: RedeemOrderDeps,
  order: Order,
  cause: AppError,
): Promise<Result<Order, AppError>> {
  const failed = await deps.orders.updateStatus(order.id, 'FAILED', {}, order.status);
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
  const submitted = await deps.chain.submitPayment(
    deps.issuerAddress,
    wallet,
    USTBL,
    order.sharesMinor,
    legMemo(order.id, 'return'),
  );

  if (submitted.ok) {
    const updated = await deps.orders.updateStatus(order.id, 'REFUNDED', {
      refundTxHash: submitted.value,
    }, order.status);
    if (!updated.ok) return updated;

    await publishFailure(deps, updated.value, 'REFUNDED', cause);
    return err(cause);
  }

  const outcome = await resolveLegErrorOutcome(
    {
      chain: deps.chain,
      source: deps.issuerAddress,
      memo: legMemo(order.id, 'return'),
      expect: {
        counterparty: wallet,
        asset: USTBL,
        amount: order.sharesMinor,
      },
      recordedTxHash: order.refundTxHash,
    },
    submitted.error,
  );
  if (!outcome.ok) {
    // The chain lookup itself failed: outcome unknown, no terminal state.
    return err(
      new AppError(
        'CONFLICT',
        'Return outcome is unknown; order is resumable',
        outcome.error,
      ),
    );
  }

  if (outcome.value === 'found') {
    const found = await deps.chain.findPaymentByMemo(
      deps.issuerAddress,
      legMemo(order.id, 'return'),
      {
        counterparty: wallet,
        asset: USTBL,
        amount: order.sharesMinor,
      },
    );
    if (!found.ok) {
      // The chain lookup itself failed: outcome unknown, no terminal state.
      return err(
        new AppError(
          'CONFLICT',
          'Return outcome is unknown; order is resumable',
          found.error,
        ),
      );
    }
    if (found.value !== null) {
      const updated = await deps.orders.updateStatus(order.id, 'REFUNDED', {
        refundTxHash: found.value,
      }, order.status);
      if (!updated.ok) return updated;

      await publishFailure(deps, updated.value, 'REFUNDED', cause);
      return err(cause);
    }
    return err(
      new AppError('CHAIN', 'Return lookup changed unexpectedly', submitted.error),
    );
  }

  if (outcome.value === 'unknown') {
    return err(
      new AppError('CONFLICT', 'Return outcome is unknown; order is resumable'),
    );
  }

  const suspended = await deps.orders.updateStatus(order.id, 'SUSPENSE', {}, order.status);
  if (!suspended.ok) return suspended;

  await publishReconBreak(deps, suspended.value, submitted.error);
  return err(
    new AppError(
      'CHAIN',
      'Payout failed and the USTBL return could not be submitted',
      submitted.error,
    ),
  );
}
