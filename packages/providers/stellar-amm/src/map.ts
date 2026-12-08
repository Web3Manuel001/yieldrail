import {
  AppError,
  err,
  ok,
  parseUnits,
  type ProviderPosition,
  type ProviderTx,
  type Result,
} from '@yieldrail/core';
import type {
  HorizonOperationRecord,
  HorizonTransactionRecord,
  LiquidityPoolRecord,
} from '@yieldrail/stellar';

import { poolPositionValue, type NumeraireRule } from './pool-nav';
import type { PoolState } from './bounds';

/**
 * Normalized mapping: raw Horizon records → the provider model. Every
 * parse failure is a VALIDATION Result — no silent zeros, no floats.
 * Position valuation goes through the explicit numeraire rule on the
 * context (pool-nav.ts); a non-USD-stable pool is VALIDATION, never a
 * guessed price.
 */

export interface PoolMapContext {
  /** Registry key of this provider (`stellar-amm`). */
  readonly providerId: string;
  /** The pool this adapter serves; foreign pool ids are rejected. */
  readonly poolId: string;
  /** The single investor this adapter instance serves. */
  readonly investorId: string;
  /** Explicit rule for valuing the pool's two reserves (par assumption). */
  readonly numeraire: NumeraireRule;
}

/** Parse a Horizon pool record into integer pool state. */
export function parsePoolState(
  record: LiquidityPoolRecord,
): Result<PoolState, AppError> {
  const reserveA = record.reserves[0];
  const reserveB = record.reserves[1];
  if (reserveA === undefined || reserveB === undefined) {
    return err(new AppError('VALIDATION', 'Pool must have two reserves'));
  }
  try {
    const state: PoolState = {
      assetA: reserveA.asset,
      assetB: reserveB.asset,
      reserveA: parseUnits(reserveA.amount),
      reserveB: parseUnits(reserveB.amount),
      totalShares: parseUnits(record.total_shares),
    };
    if (state.totalShares <= 0n) {
      return err(new AppError('VALIDATION', 'Pool has no shares outstanding'));
    }
    if (state.reserveA < 0n || state.reserveB < 0n) {
      return err(new AppError('VALIDATION', 'Pool reserves cannot be negative'));
    }
    return ok(state);
  } catch (error) {
    return err(new AppError('VALIDATION', 'Pool record has invalid amounts', error));
  }
}

/**
 * Map one liquidity-pool operation (already verified to belong to this
 * pool) plus its transaction into a normalized movement. Deposits are
 * subscribes, withdrawals are redeems; amounts come from the executed
 * reserves and shares Horizon reports, parsed with parseUnits (bigint).
 */
export function mapPoolOperationTx(input: {
  readonly context: PoolMapContext;
  readonly operation: HorizonOperationRecord;
  readonly tx: HorizonTransactionRecord;
}): Result<ProviderTx, AppError> {
  const { context, operation, tx } = input;
  if (operation.liquidity_pool_id !== context.poolId) {
    return err(new AppError('VALIDATION', 'Operation belongs to a different pool'));
  }
  if (tx.created_at === undefined) {
    return err(new AppError('VALIDATION', 'Transaction created_at is required'));
  }

  const isDeposit = operation.type === 'liquidity_pool_deposit';
  const isWithdraw = operation.type === 'liquidity_pool_withdraw';
  if (!isDeposit && !isWithdraw) {
    return err(
      new AppError('VALIDATION', `Not a liquidity pool operation: ${operation.type}`),
    );
  }

  const cash = isDeposit
    ? operation.reserves_deposited?.[0]?.amount
    : operation.reserves_received?.[0]?.amount;
  const shares = isDeposit ? operation.shares_received : operation.shares;
  if (cash === undefined || shares === undefined) {
    return err(
      new AppError('VALIDATION', 'Pool operation is missing executed amounts'),
    );
  }

  try {
    return ok({
      providerId: context.providerId,
      txId: tx.hash,
      kind: isDeposit ? 'subscribe' : 'redeem',
      investorId: context.investorId,
      productId: context.poolId,
      amountMinor: parseUnits(cash),
      sharesMinor: parseUnits(shares),
      occurredAt: tx.created_at,
      simulated: false,
    });
  } catch (error) {
    return err(
      new AppError('VALIDATION', 'Pool operation has invalid amounts', error),
    );
  }
}

/** Map an LP share balance line to a normalized position, valued at pool state. */
export function mapLpPosition(input: {
  readonly context: PoolMapContext;
  /** The account's `liquidity_pool_shares` balance line. */
  readonly sharesBalance: string;
  readonly pool: PoolState;
}): Result<ProviderPosition, AppError> {
  let sharesMinor: bigint;
  try {
    sharesMinor = parseUnits(input.sharesBalance);
  } catch (error) {
    return err(
      new AppError('VALIDATION', 'LP share balance is invalid', error),
    );
  }
  const valued = poolPositionValue(
    sharesMinor,
    input.pool,
    input.pool.totalShares,
    input.context.numeraire,
  );
  if (!valued.ok) return valued;
  return ok({
    providerId: input.context.providerId,
    investorId: input.context.investorId,
    productId: input.context.poolId,
    sharesMinor,
    valueMinor: valued.value.value,
    simulated: false,
  });
}
