import type { Order } from '../orders/order';
import type { DomainEvent } from '../ports/event-bus.port';
import { AppError } from '../shared/errors';
import { err, ok, type Result } from '../shared/result';
import type { OrderSettledPayload } from './order.events';
import { publishFailure } from './order.events';
import type { RedeemOrderDeps, RedeemOrderResult } from './redeem.order';
import { fail, returnUstbl } from './redeem.saga.compensation';
import { legMemo, recordedLeg } from './subscribe.saga.leg';

const USDC = 'USDC';
const USTBL = 'USTBL';

async function burn(
  deps: RedeemOrderDeps,
  order: Order,
  wallet: string,
  resuming: boolean,
): Promise<Result<Order, AppError>> {
  // On a fresh order the ledger position must cover the shares. On resume the
  // clawback may already have landed with a lost hash, so the memo scan has to
  // win over a position check the ledger has not caught up with yet.
  if (!resuming) {
    const position = deps.ledger.getPosition(order.investorId, USTBL);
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
  if (!clawed.ok) return fail(deps, order, clawed.error);

  return deps.orders.updateStatus(order.id, 'BURNING', {
    burnTxHash: clawed.value,
  });
}

async function payout(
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
  if (!paid.ok) return returnUstbl(deps, order, wallet, paid.error);

  return deps.orders.updateStatus(order.id, 'PAYING', {
    payoutTxHash: paid.value,
  });
}

async function settle(
  deps: RedeemOrderDeps,
  order: Order,
): Promise<Result<RedeemOrderResult, AppError>> {
  if (order.payoutTxHash === null) {
    return err(
      new AppError('CONFLICT', 'Order is PAYING without a payout hash'),
    );
  }

  const now = deps.clock.now();
  if (Number.isNaN(now.getTime())) {
    return err(new AppError('INTERNAL', 'Clock returned an invalid date'));
  }

  const posted = deps.ledger.postRedeem({
    orderId: order.id,
    investorId: order.investorId,
    productId: order.productId,
    usdcAmountMinor: order.usdcAmountMinor,
    sharesMinor: order.sharesMinor,
    effectiveDate: now.toISOString().slice(0, 10),
  });
  if (!posted.ok) return posted;

  const settled = deps.orders.updateStatus(order.id, 'SETTLED');
  if (!settled.ok) return settled;

  const event: DomainEvent<'order.settled', OrderSettledPayload> = {
    type: 'order.settled',
    occurredAt: now.toISOString(),
    payload: {
      kind: settled.value.kind,
      orderId: settled.value.id,
      investorId: settled.value.investorId,
      productId: settled.value.productId,
      usdcAmountMinor: settled.value.usdcAmountMinor.toString(),
      sharesMinor: settled.value.sharesMinor.toString(),
      navScaled: settled.value.navScaled.toString(),
      collectTxHash: settled.value.collectTxHash ?? '',
      mintTxHash: settled.value.mintTxHash ?? '',
      burnTxHash: settled.value.burnTxHash ?? '',
      payoutTxHash: settled.value.payoutTxHash ?? '',
    },
  };

  try {
    await deps.events.publish(event);
  } catch (error) {
    return err(
      new AppError('INTERNAL', 'Failed to publish order.settled', error),
    );
  }

  return ok({ order: settled.value });
}

/**
 * Detect a USTBL return that already landed on chain but whose status update
 * was lost. Without this guard a resumed payout would pay the investor and the
 * returned shares would be a double benefit.
 */
async function returnedOnChain(
  deps: RedeemOrderDeps,
  order: Order,
): Promise<Result<Order | null, AppError>> {
  const found = await deps.chain.findPaymentByMemo(
    deps.issuerAddress,
    legMemo(order.id, 'return'),
  );
  if (!found.ok) return found;
  if (found.value === null) return ok(null);

  const updated = deps.orders.updateStatus(order.id, 'REFUNDED', {
    refundTxHash: found.value,
  });
  if (!updated.ok) return updated;

  const cause = new AppError(
    'CONFLICT',
    'Redemption was already returned on chain',
  );
  await publishFailure(deps, updated.value, 'REFUNDED', cause);
  return ok(updated.value);
}

/** Resume the compensatable redemption saga from the persisted status. */
export async function runRedeemSaga(
  deps: RedeemOrderDeps,
  order: Order,
  wallet: string,
  resuming = false,
): Promise<Result<RedeemOrderResult, AppError>> {
  let current = order;

  if (current.status === 'BURNING' || current.status === 'PAYING') {
    const guard = await returnedOnChain(deps, current);
    if (!guard.ok) return guard;
    if (guard.value !== null) {
      return err(
        new AppError('CONFLICT', 'Redemption was already returned on chain'),
      );
    }
  }

  if (current.status === 'PENDING') {
    const burned = await burn(deps, current, wallet, resuming);
    if (!burned.ok) return burned;
    current = burned.value;
  }

  if (current.status === 'BURNING') {
    const decision = await recordedLeg(deps.chain, current.burnTxHash, 'burn');
    if (!decision.ok) return decision;

    if (decision.value === 'retry') {
      const burned = await burn(deps, current, wallet, resuming);
      if (!burned.ok) return burned;
      current = burned.value;
    }

    const paid = await payout(deps, current, wallet);
    if (!paid.ok) return paid;
    current = paid.value;
  }

  if (current.status === 'PAYING') {
    const decision = await recordedLeg(
      deps.chain,
      current.payoutTxHash,
      'payout',
    );
    if (!decision.ok) return decision;

    if (decision.value === 'retry') {
      const paid = await payout(deps, current, wallet);
      if (!paid.ok) return paid;
      current = paid.value;
    }

    return settle(deps, current);
  }

  if (current.status === 'SETTLED') return ok({ order: current });

  return err(
    new AppError('CONFLICT', `Order cannot resume from ${current.status}`),
  );
}
