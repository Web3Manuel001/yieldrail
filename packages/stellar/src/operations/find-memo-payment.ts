import { AppError, err, ok, parseUnits, type Result } from '@yieldrail/core';

import type { HorizonGateway, HorizonOperationRecord } from '../gateway';
import { memoMatches } from './memo';

/** Counterparty/asset/amount checks applied to a memo-matched operation. */
export interface MemoOperationExpectation {
  readonly counterparty: string;
  readonly asset: string;
  readonly amount: bigint;
}

/**
 * The operation must move exactly the expected asset and amount with the
 * counterparty on the correct side: a payment delivers to them, a clawback
 * takes from them. Anything else is not this leg's transaction.
 */
function operationMatches(
  operation: HorizonOperationRecord | undefined,
  expectation: MemoOperationExpectation,
): boolean {
  if (operation === undefined) return false;
  const paysCounterparty =
    operation.type === 'payment' &&
    operation.destination === expectation.counterparty;
  const clawsCounterparty =
    operation.type === 'clawback' &&
    operation.from === expectation.counterparty;
  if (!paysCounterparty && !clawsCounterparty) return false;
  if (operation.asset_code !== expectation.asset) return false;
  if (operation.amount === undefined) return false;
  try {
    return parseUnits(operation.amount) === expectation.amount;
  } catch {
    return false;
  }
}

async function verifyOperation(
  gateway: HorizonGateway,
  hash: string,
  expectation: MemoOperationExpectation,
): Promise<Result<boolean, AppError>> {
  if (gateway.getTransactionOperations === undefined) {
    return err(
      new AppError('CHAIN', 'Horizon operation lookup is not configured'),
    );
  }
  try {
    const operations = await gateway.getTransactionOperations(hash);
    return ok(
      operations.some((operation) => operationMatches(operation, expectation)),
    );
  } catch (error) {
    return err(
      new AppError('CHAIN', 'Failed to read transaction operations', error),
    );
  }
}

/**
 * Find a successful transaction already submitted by `source` with the same
 * memo. Returning its hash makes a payment retry idempotent at the chain level.
 *
 * When `expect` is supplied the matched transaction's operation must verify
 * its counterparty, asset, and exact amount. If operations cannot be read,
 * the lookup fails closed as CHAIN.
 */
export async function findSuccessfulPaymentByMemo(
  gateway: HorizonGateway,
  source: string,
  memo: string,
  expect?: MemoOperationExpectation,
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
    const memoMatch = recent.find(
      (record) =>
        record.successful === true &&
        record.source_account === source &&
        memoMatches(record, memo),
    );
    if (memoMatch === undefined) return ok(null);
    if (expect === undefined) return ok(memoMatch.hash);

    const verified = await verifyOperation(gateway, memoMatch.hash, expect);
    if (!verified.ok) return verified;
    return ok(verified.value ? memoMatch.hash : null);
  } catch (error) {
    return err(
      new AppError('CHAIN', 'Failed to scan source account transactions', error),
    );
  }
}
