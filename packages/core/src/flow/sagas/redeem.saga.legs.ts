import type { Order } from '../orders/order';
import { AppError } from '../../shared/errors';
import { err, type Result } from '../../shared/result';
import { resolveLegErrorOutcome } from './leg-outcome';
import type { RedeemOrderDeps } from '../use-cases/redeem.order';
import { fail, returnUstbl } from './redeem.saga.compensation';
import { legMemo, USDC, USTBL } from './subscribe.saga.leg';

export async function burn(
  deps: RedeemOrderDeps,
  order: Order,
  wallet: string,
  resuming: boolean,
): Promise<Result<Order, AppError>> {
  // On a fresh order the ledger position must cover the shares. On resume the
  // clawback may already have landed with a lost hash, so the memo scan has to
  // win over a position check the ledger has not caught up with yet.
  if (!resuming) {
    const position = await deps.ledger.getPosition(order.investorId, USTBL);
    if (!position.ok) return position;
    if (position.value < order.sharesMinor) {
      return fail(
        deps,
        order,
        new AppError('INSUFFICIENT_FUNDS', 'Investor holds insufficient USTBL'),
      );
    }
  }

  const clawed = await deps.chain.clawback(
    wallet,
    USTBL,
    order.sharesMinor,
    legMemo(order.id, 'burn'),
  );
  if (!clawed.ok) {
    const outcome = await resolveLegErrorOutcome(
      {
        chain: deps.chain,
        source: deps.issuerAddress,
        memo: legMemo(order.id, 'burn'),
        expect: {
          counterparty: wallet,
          asset: USTBL,
          amount: order.sharesMinor,
        },
        recordedTxHash: order.burnTxHash,
      },
      clawed.error,
    );
    if (!outcome.ok) {
      // The chain lookup itself failed: outcome unknown, no terminal state.
      return err(
        new AppError(
          'CONFLICT',
          'Clawback outcome is unknown; order is resumable',
          outcome.error,
        ),
      );
    }
    if (outcome.value === 'unknown') {
      return err(
        new AppError('CONFLICT', 'Clawback outcome is unknown; order is resumable'),
      );
    }
    if (outcome.value === 'found') {
      const found = await deps.chain.findPaymentByMemo(
        deps.issuerAddress,
        legMemo(order.id, 'burn'),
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
            'Clawback outcome is unknown; order is resumable',
            found.error,
          ),
        );
      }
      if (found.value !== null) {
        return await deps.orders.updateStatus(order.id, 'BURNING', {
          burnTxHash: found.value,
        }, order.status);
      }
      return err(
        new AppError('CHAIN', 'Clawback lookup changed unexpectedly', clawed.error),
      );
    }
    return fail(deps, order, clawed.error);
  }

  return await deps.orders.updateStatus(order.id, 'BURNING', {
    burnTxHash: clawed.value,
  }, order.status);
}

export async function payout(
  deps: RedeemOrderDeps,
  order: Order,
  wallet: string,
): Promise<Result<Order, AppError>> {
  if (order.burnTxHash === null) {
    return err(
      new AppError('CONFLICT', 'Order is BURNING without a burn hash'),
    );
  }

  const paid = await deps.chain.submitPayment(
    deps.issuerAddress,
    wallet,
    USDC,
    order.usdcAmountMinor,
    legMemo(order.id, 'payout'),
  );
  if (!paid.ok) {
    const outcome = await resolveLegErrorOutcome(
      {
        chain: deps.chain,
        source: deps.issuerAddress,
        memo: legMemo(order.id, 'payout'),
        expect: {
          counterparty: wallet,
          asset: USDC,
          amount: order.usdcAmountMinor,
        },
        recordedTxHash: order.payoutTxHash,
      },
      paid.error,
    );
    if (!outcome.ok) {
      // The chain lookup itself failed: outcome unknown, no terminal state.
      return err(
        new AppError(
          'CONFLICT',
          'Payout outcome is unknown; order is resumable',
          outcome.error,
        ),
      );
    }
    if (outcome.value === 'unknown') {
      return err(
        new AppError('CONFLICT', 'Payout outcome is unknown; order is resumable'),
      );
    }
    if (outcome.value === 'found') {
      const found = await deps.chain.findPaymentByMemo(
        deps.issuerAddress,
        legMemo(order.id, 'payout'),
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
            'Payout outcome is unknown; order is resumable',
            found.error,
          ),
        );
      }
      if (found.value !== null) {
        return await deps.orders.updateStatus(order.id, 'PAYING', {
          payoutTxHash: found.value,
        }, order.status);
      }
      return err(
        new AppError('CHAIN', 'Payout lookup changed unexpectedly', paid.error),
      );
    }
    return returnUstbl(deps, order, wallet, paid.error);
  }

  return await deps.orders.updateStatus(order.id, 'PAYING', {
    payoutTxHash: paid.value,
  }, order.status);
}
