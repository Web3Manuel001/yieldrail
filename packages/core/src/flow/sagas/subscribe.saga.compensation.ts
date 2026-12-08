import type { Order } from '../orders/order';
import { AppError } from '../../shared/errors';
import { err, type Result } from '../../shared/result';
import { publishFailure, publishReconBreak } from '../events/order.events';
import type { SubscribeOrderDeps } from '../use-cases/subscribe.order';
import { resolveLegErrorOutcome } from './leg-outcome';
import { legMemo } from './subscribe.saga.leg';

const USDC = 'USDC';

/** Mark a subscription FAILED and notify; nothing has to be returned. */
export async function fail(
  deps: SubscribeOrderDeps,
  order: Order,
  cause: AppError,
): Promise<Result<Order, AppError>> {
  const failed = await deps.orders.updateStatus(order.id, 'FAILED', {}, order.status);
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
  const submitted = await deps.chain.submitPayment(
    deps.issuerAddress,
    wallet,
    USDC,
    order.usdcAmountMinor,
    legMemo(order.id, 'refund'),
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
      memo: legMemo(order.id, 'refund'),
      expect: {
        counterparty: wallet,
        asset: USDC,
        amount: order.usdcAmountMinor,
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
        'Refund outcome is unknown; order is resumable',
        outcome.error,
      ),
    );
  }

  if (outcome.value === 'found') {
    const found = await deps.chain.findPaymentByMemo(
      deps.issuerAddress,
      legMemo(order.id, 'refund'),
      {
        counterparty: wallet,
        asset: USDC,
        amount: order.usdcAmountMinor,
      },
    );
    if (!found.ok) {
      // The chain lookup itself failed: outcome unknown, no terminal state.
      return err(
        new AppError(
          'CONFLICT',
          'Refund outcome is unknown; order is resumable',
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
      new AppError('CHAIN', 'Refund lookup changed unexpectedly', submitted.error),
    );
  }

  if (outcome.value === 'unknown') {
    return err(
      new AppError('CONFLICT', 'Refund outcome is unknown; order is resumable'),
    );
  }

  const suspended = await deps.orders.updateStatus(order.id, 'SUSPENSE', {}, order.status);
  if (!suspended.ok) return suspended;

  await publishReconBreak(deps, suspended.value, cause);
  return err(
    new AppError(
      'CHAIN',
      'Mint failed and the USDC refund could not be submitted',
      submitted.error,
    ),
  );
}
