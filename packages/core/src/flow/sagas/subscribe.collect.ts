import type { Order } from '../orders/order';
import { AppError } from '../../shared/errors';
import { err, type Result } from '../../shared/result';
import { resolveLegErrorOutcome } from './leg-outcome';
import type { SubscribeOrderDeps } from '../use-cases/subscribe.order';
import { fail } from './subscribe.saga.compensation';
import { legMemo, USDC } from './subscribe.saga.leg';

export async function collect(
  deps: SubscribeOrderDeps,
  order: Order,
  wallet: string,
  resuming: boolean,
): Promise<Result<Order, AppError>> {
  const balance = await deps.chain.getBalance(wallet, USDC);
  if (!balance.ok) return balance;
  const short = balance.value < order.usdcAmountMinor;
  if (short && !resuming) {
    return fail(
      deps,
      order,
      new AppError('INSUFFICIENT_FUNDS', 'Investor has insufficient USDC'),
    );
  }

  // On a replay the balance may already reflect a collect whose hash was
  // lost; submitPayment's memo scan decides whether to reuse it.
  const paid = await deps.chain.submitPayment(
    wallet,
    deps.issuerAddress,
    USDC,
    order.usdcAmountMinor,
    legMemo(order.id, 'collect'),
  );
  if (!paid.ok) {
    const outcome = await resolveLegErrorOutcome(
      {
        chain: deps.chain,
        source: wallet,
        memo: legMemo(order.id, 'collect'),
        expect: {
          counterparty: deps.issuerAddress,
          asset: USDC,
          amount: order.usdcAmountMinor,
        },
        recordedTxHash: order.collectTxHash,
      },
      paid.error,
    );
    if (!outcome.ok) {
      // The chain lookup itself failed: outcome unknown, no terminal state.
      return err(
        new AppError(
          'CONFLICT',
          'Collect outcome is unknown; order is resumable',
          outcome.error,
        ),
      );
    }
    if (outcome.value === 'unknown') {
      return err(
        new AppError('CONFLICT', 'Collect outcome is unknown; order is resumable'),
      );
    }
    // The memo scan found the collect (or the submission is known pre-submit).
    if (outcome.value === 'found') {
      const found = await deps.chain.findPaymentByMemo(
        wallet,
        legMemo(order.id, 'collect'),
        {
          counterparty: deps.issuerAddress,
          asset: USDC,
          amount: order.usdcAmountMinor,
        },
      );
      if (!found.ok) {
        // The chain lookup itself failed: outcome unknown, no terminal state.
        return err(
          new AppError(
            'CONFLICT',
            'Collect outcome is unknown; order is resumable',
            found.error,
          ),
        );
      }
      if (found.value !== null) {
        return await deps.orders.updateStatus(order.id, 'COLLECTING', {
          collectTxHash: found.value,
        }, order.status);
      }
      return err(
        new AppError('CHAIN', 'Collect lookup changed unexpectedly', paid.error),
      );
    }
    // The outcome is now known, so terminating is safe: nothing moved
    // (pre-submit) or the recorded collect is confirmed failed. A short
    // balance is the underlying cause, so surface it as INSUFFICIENT_FUNDS
    // rather than the submission error.
    return fail(
      deps,
      order,
      short
        ? new AppError('INSUFFICIENT_FUNDS', 'Investor has insufficient USDC')
        : paid.error,
    );
  }

  return await deps.orders.updateStatus(order.id, 'COLLECTING', {
    collectTxHash: paid.value,
  }, order.status);
}
