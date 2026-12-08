import { AppError, err, ok, type Result } from '@yieldrail/core';

import type { HorizonGateway, HorizonOperationRecord } from '../gateway';
import { memoMatches } from './memo';

export type PoolOpType = 'liquidity_pool_deposit' | 'liquidity_pool_withdraw';

export interface PoolMemoExpectation {
  readonly liquidityPoolId: string;
  readonly type: PoolOpType;
}

function operationMatches(
  operation: HorizonOperationRecord,
  expectation: PoolMemoExpectation,
): boolean {
  return (
    operation.type === expectation.type &&
    operation.liquidity_pool_id === expectation.liquidityPoolId
  );
}

/**
 * Find a successful transaction already submitted by `source` carrying this
 * memo, verified against the expected pool operation. Returning its hash
 * makes a deposit or withdraw retry idempotent at the chain level — the
 * same rule as payments: memo found and verified => reuse, never resubmit.
 */
export async function findSuccessfulPoolTxByMemo(
  gateway: HorizonGateway,
  source: string,
  memo: string,
  expectation: PoolMemoExpectation,
): Promise<Result<string | null, AppError>> {
  if (gateway.getAccountTransactions === undefined) {
    return err(
      new AppError('INTERNAL', 'Horizon transaction lookup is not configured'),
    );
  }

  try {
    const recent = await gateway.getAccountTransactions(source, {
      limit: 50,
      order: 'desc',
    });
    const match = recent.find(
      (record) =>
        record.successful === true &&
        record.source_account === source &&
        memoMatches(record, memo),
    );
    if (match === undefined) return ok(null);

    if (gateway.getTransactionOperations === undefined) {
      return err(
        new AppError('CHAIN', 'Horizon operation lookup is not configured'),
      );
    }
    const operations = await gateway.getTransactionOperations(match.hash);
    const verified = operations.some((operation) =>
      operationMatches(operation, expectation),
    );
    return ok(verified ? match.hash : null);
  } catch (error) {
    if (error instanceof AppError) return err(error);
    return err(
      new AppError('CHAIN', 'Failed to scan source account transactions', error),
    );
  }
}
