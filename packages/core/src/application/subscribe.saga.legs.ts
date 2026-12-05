import type { Order } from '../orders/order';
import { AppError } from '../shared/errors';
import { err, type Result } from '../shared/result';
import { resolveLegErrorOutcome } from './leg-outcome';
import { publishFailure } from './order.events';
import type { SubscribeOrderDeps } from './subscribe.order';
import { fail, refund } from './subscribe.saga.compensation';
import { legMemo, USDC, USTBL } from './subscribe.saga.leg';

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
        return deps.orders.updateStatus(order.id, 'COLLECTING', {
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

  return deps.orders.updateStatus(order.id, 'COLLECTING', {
    collectTxHash: paid.value,
  }, order.status);
}

export async function mint(
  deps: SubscribeOrderDeps,
  order: Order,
  wallet: string,
): Promise<Result<Order, AppError>> {
  if (order.collectTxHash === null) {
    return err(
      new AppError('CONFLICT', 'Order is COLLECTING without a collect hash'),
    );
  }

  // A prior refund means the USDC is already back with the investor. Minting
  // now would pay them twice, so finalize the order as REFUNDED instead.
  const priorRefund = await deps.chain.findPaymentByMemo(
    deps.issuerAddress,
    legMemo(order.id, 'refund'),
    {
      counterparty: wallet,
      asset: USDC,
      amount: order.usdcAmountMinor,
    },
  );
  if (!priorRefund.ok) {
    // The chain lookup itself failed: outcome unknown, do not mint blind.
    return err(
      new AppError(
        'CONFLICT',
        'Refund outcome is unknown; order is resumable',
        priorRefund.error,
      ),
    );
  }
  if (priorRefund.value !== null) {
    const updated = deps.orders.updateStatus(order.id, 'REFUNDED', {
      refundTxHash: priorRefund.value,
    }, order.status);
    if (!updated.ok) return updated;

    const cause = new AppError(
      'CONFLICT',
      'Order was already refunded before minting',
    );
    await publishFailure(deps, updated.value, 'REFUNDED', cause);
    return err(cause);
  }

  // An issuing account creates its own asset; it needs no trustline balance.
  const minted = await deps.chain.submitPayment(
    deps.issuerAddress,
    wallet,
    USTBL,
    order.sharesMinor,
    legMemo(order.id, 'mint'),
  );
  if (!minted.ok) {
    // Never compensate on an unknown outcome: a refund is only safe when the
    // chain proves no USTBL moved. Everything else stays resumable.
    const outcome = await resolveLegErrorOutcome(
      {
        chain: deps.chain,
        source: deps.issuerAddress,
        memo: legMemo(order.id, 'mint'),
        expect: {
          counterparty: wallet,
          asset: USTBL,
          amount: order.sharesMinor,
        },
        recordedTxHash: order.mintTxHash,
      },
      minted.error,
    );
    if (!outcome.ok) {
      // (b) A chain lookup failed: outcome unknown, do NOT refund.
      return err(
        new AppError(
          'CONFLICT',
          'mint outcome unknown; order remains resumable',
          outcome.error,
        ),
      );
    }
    if (outcome.value === 'found') {
      // (c) The mint DID land: record its hash and carry on.
      const found = await deps.chain.findPaymentByMemo(
        deps.issuerAddress,
        legMemo(order.id, 'mint'),
        {
          counterparty: wallet,
          asset: USTBL,
          amount: order.sharesMinor,
        },
      );
      if (!found.ok) {
        return err(
          new AppError(
            'CONFLICT',
            'mint outcome unknown; order remains resumable',
            found.error,
          ),
        );
      }
      if (found.value !== null) {
        return deps.orders.updateStatus(order.id, 'MINTING', {
          mintTxHash: found.value,
        }, order.status);
      }
      return err(
        new AppError('CHAIN', 'Mint lookup changed unexpectedly', minted.error),
      );
    }
    if (
      outcome.value === 'pre-submit' ||
      outcome.value === 'confirmed-failed'
    ) {
      // (d) Pre-submit: nothing moved. Confirmed-failed: the recorded tx is
      // proven failed, so no USTBL landed and the refund cannot double-pay.
      return refund(deps, order, wallet, minted.error);
    }
    // (e) CHAIN or any other code with no match on chain: unknown, no refund.
    return err(
      new AppError(
        'CONFLICT',
        'mint outcome unknown; order remains resumable',
        minted.error,
      ),
    );
  }

  return deps.orders.updateStatus(order.id, 'MINTING', {
    mintTxHash: minted.value,
  }, order.status);
}
