import {
  AppError,
  err,
  ok,
  type ProviderRedeemResult,
  type ProviderSubscribeResult,
  type Result,
} from '@yieldrail/core';
import {
  findSuccessfulPoolTxByMemo,
  liquidityPoolDeposit,
  liquidityPoolWithdraw,
  type HorizonGateway,
  type PoolOpType,
} from '@yieldrail/stellar';

import type { DepositBounds, WithdrawBounds } from './bounds';
import { parseExecutedAmounts } from './read';

export interface ExecutedPoolLeg {
  readonly hash: string;
  readonly sharesMinor: bigint;
  readonly amountMinor: bigint;
}

/**
 * Read the executed shares/cash of a submitted pool leg. Fails closed when
 * operations cannot be read — the caller must never report a movement it
 * cannot prove from chain data.
 */
async function readExecutedLeg(
  gateway: HorizonGateway,
  hash: string,
  poolId: string,
  type: PoolOpType,
): Promise<Result<ExecutedPoolLeg, AppError>> {
  if (gateway.getTransactionOperations === undefined) {
    return err(
      new AppError('CHAIN', 'Horizon operation lookup is not configured'),
    );
  }
  try {
    const operations = await gateway.getTransactionOperations(hash);
    const operation = operations.find(
      (candidate) =>
        candidate.type === type && candidate.liquidity_pool_id === poolId,
    );
    if (operation === undefined) {
      return err(
        new AppError('CHAIN', `Executed ${type} not found for tx ${hash}`),
      );
    }
    const parsed = parseExecutedAmounts(operation);
    if (!parsed.ok) return parsed;
    return ok({ hash, ...parsed.value });
  } catch (error) {
    if (error instanceof AppError) return err(error);
    return err(
      new AppError('CHAIN', 'Failed to read executed pool leg', error),
    );
  }
}

/**
 * On an unknown submit outcome, first look for the memo on chain (rule 3):
 * found => the movement happened, return it as success; not found => the
 * submit error stands and the leg stays resumable by memo.
 */
async function recoverByMemo(
  gateway: HorizonGateway,
  source: string,
  memo: string,
  poolId: string,
  type: PoolOpType,
): Promise<Result<ExecutedPoolLeg | null, AppError>> {
  const found = await findSuccessfulPoolTxByMemo(gateway, source, memo, {
    liquidityPoolId: poolId,
    type,
  });
  if (!found.ok) return found;
  if (found.value === null) return ok(null);
  return readExecutedLeg(gateway, found.value, poolId, type);
}

export interface SubmitDepositArgs {
  readonly gateway: HorizonGateway;
  readonly networkPassphrase: string;
  readonly source: string;
  readonly signer: import('@stellar/stellar-sdk').Keypair;
  readonly poolId: string;
  readonly bounds: DepositBounds;
  readonly memo: string;
}

/** Submit an idempotent deposit and return the executed leg. */
export async function submitDeposit(
  args: SubmitDepositArgs,
): Promise<Result<ExecutedPoolLeg, AppError>> {
  const submitted = await liquidityPoolDeposit(args.gateway, args.networkPassphrase, {
    source: args.source,
    signer: args.signer,
    liquidityPoolId: args.poolId,
    maxAmountA: args.bounds.maxAmountA,
    maxAmountB: args.bounds.maxAmountB,
    minPrice: args.bounds.minPrice,
    maxPrice: args.bounds.maxPrice,
    memo: args.memo,
  });
  if (!submitted.ok) {
    const recovered = await recoverByMemo(
      args.gateway,
      args.source,
      args.memo,
      args.poolId,
      'liquidity_pool_deposit',
    );
    if (!recovered.ok) return recovered;
    if (recovered.value !== null) return ok(recovered.value);
    return err(submitted.error);
  }
  return readExecutedLeg(
    args.gateway,
    submitted.value.hash,
    args.poolId,
    'liquidity_pool_deposit',
  );
}

export interface SubmitWithdrawArgs {
  readonly gateway: HorizonGateway;
  readonly networkPassphrase: string;
  readonly source: string;
  readonly signer: import('@stellar/stellar-sdk').Keypair;
  readonly poolId: string;
  /** LP shares to burn, minor units. */
  readonly shares: bigint;
  readonly bounds: WithdrawBounds;
  readonly memo: string;
}

/** Submit an idempotent withdrawal and return the executed leg. */
export async function submitWithdraw(
  args: SubmitWithdrawArgs,
): Promise<Result<ExecutedPoolLeg, AppError>> {
  const submitted = await liquidityPoolWithdraw(args.gateway, args.networkPassphrase, {
    source: args.source,
    signer: args.signer,
    liquidityPoolId: args.poolId,
    shares: args.shares,
    minAmountA: args.bounds.minAmountA,
    minAmountB: args.bounds.minAmountB,
    memo: args.memo,
  });
  if (!submitted.ok) {
    const recovered = await recoverByMemo(
      args.gateway,
      args.source,
      args.memo,
      args.poolId,
      'liquidity_pool_withdraw',
    );
    if (!recovered.ok) return recovered;
    if (recovered.value !== null) return ok(recovered.value);
    return err(submitted.error);
  }
  return readExecutedLeg(
    args.gateway,
    submitted.value.hash,
    args.poolId,
    'liquidity_pool_withdraw',
  );
}

/** Shape a successful subscribe into the normalized provider result. */
export function toSubscribeResult(args: {
  readonly providerId: string;
  readonly productId: string;
  readonly leg: ExecutedPoolLeg;
}): ProviderSubscribeResult {
  return {
    providerId: args.providerId,
    txId: args.leg.hash,
    productId: args.productId,
    sharesMinor: args.leg.sharesMinor,
    simulated: false,
  };
}

/** Shape a successful redeem into the normalized provider result. */
export function toRedeemResult(args: {
  readonly providerId: string;
  readonly productId: string;
  readonly leg: ExecutedPoolLeg;
}): ProviderRedeemResult {
  return {
    providerId: args.providerId,
    txId: args.leg.hash,
    productId: args.productId,
    amountMinor: args.leg.amountMinor,
    simulated: false,
  };
}
