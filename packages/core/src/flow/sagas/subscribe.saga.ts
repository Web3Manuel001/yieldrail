import type { Order } from '../orders/order';
import type { DomainEvent } from '../../ports/event-bus.port';
import { AppError } from '../../shared/errors';
import { err, ok, type Result } from '../../shared/result';
import type { OrderSettledPayload } from '../events/order.events';
import type {
  SubscribeOrderDeps,
  SubscribeOrderResult,
} from '../use-cases/subscribe.order';
import { collect } from './subscribe.collect';
import { mint } from './subscribe.mint';
import { recordedLeg } from './subscribe.saga.leg';

async function settle(
  deps: SubscribeOrderDeps,
  order: Order,
): Promise<Result<SubscribeOrderResult, AppError>> {
  if (order.mintTxHash === null) {
    return err(new AppError('CONFLICT', 'Order is MINTING without a mint hash'));
  }

  const now = deps.clock.now();
  if (Number.isNaN(now.getTime())) {
    return err(new AppError('INTERNAL', 'Clock returned an invalid date'));
  }

  const posted = await deps.ledger.postSubscribe({
    orderId: order.id,
    investorId: order.investorId,
    productId: order.productId,
    usdcAmountMinor: order.usdcAmountMinor,
    sharesMinor: order.sharesMinor,
    effectiveDate: now.toISOString().slice(0, 10),
  });
  if (!posted.ok) return posted;

  const settled = await deps.orders.updateStatus(order.id, 'SETTLED', {}, order.status);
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

/** Resume the compensatable saga from the order's persisted status. */
export async function runSubscribeSaga(
  deps: SubscribeOrderDeps,
  order: Order,
  wallet: string,
  resuming = false,
): Promise<Result<SubscribeOrderResult, AppError>> {
  let current = order;

  if (current.status === 'PENDING') {
    const collected = await collect(deps, current, wallet, resuming);
    if (!collected.ok) return collected;
    current = collected.value;
  }

  if (current.status === 'COLLECTING') {
    const decision = await recordedLeg(
      deps.chain,
      current.collectTxHash,
      'collect',
    );
    if (!decision.ok) return decision;

    if (decision.value === 'retry') {
      const collected = await collect(deps, current, wallet, true);
      if (!collected.ok) return collected;
      current = collected.value;
    }

    const minted = await mint(deps, current, wallet);
    if (!minted.ok) return minted;
    current = minted.value;
  }

  if (current.status === 'MINTING') {
    const decision = await recordedLeg(deps.chain, current.mintTxHash, 'mint');
    if (!decision.ok) return decision;

    if (decision.value === 'retry') {
      const minted = await mint(deps, current, wallet);
      if (!minted.ok) return minted;
      current = minted.value;
    }

    return settle(deps, current);
  }

  if (current.status === 'SETTLED') return ok({ order: current });

  return err(
    new AppError('CONFLICT', `Order cannot resume from ${current.status}`),
  );
}
