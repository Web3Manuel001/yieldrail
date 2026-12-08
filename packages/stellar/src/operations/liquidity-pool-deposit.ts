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
const PRICE_PATTERN = /^\d+(\.\d{1,7})?$/;

export interface LiquidityPoolDepositInput {
  /** Deposit source; the transaction is signed by this account. */
  source: string;
  signer: Keypair;
  liquidityPoolId: string;
  /** Maximum asset A to deposit, minor units. */
  maxAmountA: bigint;
  /** Maximum asset B to deposit, minor units. */
  maxAmountB: bigint;
  /** Lower bound on depositA/depositB price (7-decimal string). */
  minPrice: string;
  /** Upper bound on depositA/depositB price (7-decimal string). */
  maxPrice: string;
  /** Optional idempotency memo; a matching successful tx is reused. */
  memo?: string;
}

export interface LiquidityPoolDepositResult {
  readonly hash: string;
  readonly liquidityPoolId: string;
}

/**
 * Deposit both assets into a liquidity pool (liquidity_pool_deposit).
 * Amounts are integer minor units and converted to Stellar's decimal wire
 * format only at the SDK boundary. With a memo the leg is idempotent: a
 * prior successful deposit with the same source+memo+pool is returned
 * instead of depositing twice.
 */
export async function liquidityPoolDeposit(
  gateway: HorizonGateway,
  networkPassphrase: string,
  input: LiquidityPoolDepositInput,
): Promise<Result<LiquidityPoolDepositResult, AppError>> {
  if (input.signer.publicKey() !== input.source) {
    return err(
      new AppError('VALIDATION', 'Deposit signer does not match the source'),
    );
  }
  if (!isValidPublicKey(input.source)) {
    return err(new AppError('VALIDATION', 'Invalid deposit source'));
  }
  if (!POOL_ID_PATTERN.test(input.liquidityPoolId)) {
    return err(new AppError('VALIDATION', 'Invalid liquidity pool id'));
  }
  if (input.maxAmountA <= 0n || input.maxAmountB <= 0n) {
    return err(new AppError('VALIDATION', 'Deposit amounts must be positive'));
  }
  if (
    !PRICE_PATTERN.test(input.minPrice) ||
    !PRICE_PATTERN.test(input.maxPrice)
  ) {
    return err(new AppError('VALIDATION', 'Invalid price bounds'));
  }

  const memo = input.memo?.trim();
  const hasMemo = memo !== undefined && memo !== '';

  if (hasMemo) {
    const existing = await findSuccessfulPoolTxByMemo(
      gateway,
      input.source,
      memo,
      { liquidityPoolId: input.liquidityPoolId, type: 'liquidity_pool_deposit' },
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
      Operation.liquidityPoolDeposit({
        liquidityPoolId: input.liquidityPoolId,
        maxAmountA: formatUnits(stroops(input.maxAmountA)),
        maxAmountB: formatUnits(stroops(input.maxAmountB)),
        minPrice: input.minPrice,
        maxPrice: input.maxPrice,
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
    return err(new AppError('CHAIN', 'Failed to submit liquidity deposit', error));
  }
}
