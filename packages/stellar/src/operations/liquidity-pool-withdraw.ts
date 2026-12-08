import {
  Account,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  AppError,
  err,
  formatUnits,
  ok,
  stroops,
  type Result,
} from '@yieldrail/core';

import type { HorizonGateway } from '../gateway';
import { isValidPublicKey } from '../keypairs';
import { findSuccessfulPoolTxByMemo } from './find-pool-tx-by-memo';
import { memoFor } from './memo';

const POOL_ID_PATTERN = /^[0-9a-f]{64}$/i;

export interface LiquidityPoolWithdrawInput {
  /** Withdraw source; the transaction is signed by this account. */
  source: string;
  signer: Keypair;
  liquidityPoolId: string;
  /** LP shares to burn, minor units. */
  shares: bigint;
  /** Minimum asset A to receive, minor units (slippage bound). */
  minAmountA: bigint;
  /** Minimum asset B to receive, minor units (slippage bound). */
  minAmountB: bigint;
  /** Optional idempotency memo; a matching successful tx is reused. */
  memo?: string;
}

export interface LiquidityPoolWithdrawResult {
  readonly hash: string;
  readonly liquidityPoolId: string;
}

/**
 * Burn LP shares to withdraw both reserves (liquidity_pool_withdraw).
 * Amounts are integer minor units and converted to Stellar's decimal wire
 * format only at the SDK boundary. With a memo the leg is idempotent: a
 * prior successful withdrawal with the same source+memo+pool is returned
 * instead of withdrawing twice.
 */
export async function liquidityPoolWithdraw(
  gateway: HorizonGateway,
  networkPassphrase: string,
  input: LiquidityPoolWithdrawInput,
): Promise<Result<LiquidityPoolWithdrawResult, AppError>> {
  if (input.signer.publicKey() !== input.source) {
    return err(
      new AppError('VALIDATION', 'Withdraw signer does not match the source'),
    );
  }
  if (!isValidPublicKey(input.source)) {
    return err(new AppError('VALIDATION', 'Invalid withdraw source'));
  }
  if (!POOL_ID_PATTERN.test(input.liquidityPoolId)) {
    return err(new AppError('VALIDATION', 'Invalid liquidity pool id'));
  }
  if (input.shares <= 0n) {
    return err(new AppError('VALIDATION', 'Withdraw shares must be positive'));
  }
  if (input.minAmountA < 0n || input.minAmountB < 0n) {
    return err(new AppError('VALIDATION', 'Withdraw bounds cannot be negative'));
  }

  const memo = input.memo?.trim();
  const hasMemo = memo !== undefined && memo !== '';

  if (hasMemo) {
    const existing = await findSuccessfulPoolTxByMemo(
      gateway,
      input.source,
      memo,
      { liquidityPoolId: input.liquidityPoolId, type: 'liquidity_pool_withdraw' },
    );
    if (!existing.ok) return existing;
    if (existing.value !== null) {
      return ok({
        hash: existing.value,
        liquidityPoolId: input.liquidityPoolId,
      });
    }
  }

  try {
    const source = await gateway.loadAccount(input.source);
    const builder = new TransactionBuilder(
      new Account(input.source, source.sequenceNumber()),
      { fee: BASE_FEE, networkPassphrase },
    ).addOperation(
      Operation.liquidityPoolWithdraw({
        liquidityPoolId: input.liquidityPoolId,
        amount: formatUnits(stroops(input.shares)),
        minAmountA: formatUnits(stroops(input.minAmountA)),
        minAmountB: formatUnits(stroops(input.minAmountB)),
      }),
    );

    if (hasMemo) builder.addMemo(memoFor(memo));

    const transaction = builder.setTimeout(30).build();
    transaction.sign(input.signer);
    const response = await gateway.submitTransaction(transaction);

    return ok({
      hash: response.hash,
      liquidityPoolId: input.liquidityPoolId,
    });
  } catch (error) {
    return err(
      new AppError('CHAIN', 'Failed to submit liquidity withdraw', error),
    );
  }
}
