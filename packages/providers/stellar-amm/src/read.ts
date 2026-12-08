import {
  AppError,
  err,
  ok,
  parseUnits,
  type ProviderFetchPositionsInput,
  type ProviderFetchTransactionsInput,
  type ProviderPosition,
  type ProviderProduct,
  type ProviderTx,
  type Result,
} from '@yieldrail/core';
import type {
  HorizonGateway,
  HorizonOperationRecord,
} from '@yieldrail/stellar';

import type { PoolState } from './bounds';
import {
  mapLpPosition,
  mapPoolOperationTx,
  parsePoolState,
  type PoolMapContext,
} from './map';
import { poolNavPerShare, type NumeraireRule } from './pool-nav';

/** The pool product: id, name, and the floored two-sided pool NAV. */
export async function readProduct(input: {
  readonly gateway: HorizonGateway;
  readonly poolId: string;
  readonly providerId: string;
  readonly productId: string;
  readonly numeraire: NumeraireRule;
}): Promise<Result<ProviderProduct, AppError>> {
  const pool = await readPoolState(input.gateway, input.poolId);
  if (!pool.ok) return pool;
  const nav = poolNavPerShare(
    pool.value,
    pool.value.totalShares,
    input.numeraire,
  );
  if (!nav.ok) return nav;
  const product: ProviderProduct = {
    providerId: input.providerId,
    productId: input.productId,
    name: `Stellar AMM LP pool ${input.poolId.slice(0, 8)}`,
    simulated: false,
    navMinor: nav.value,
  };
  return ok(product);
}

/** Read the pool's current integer state; fail closed when unconfigured. */
export async function readPoolState(
  gateway: HorizonGateway,
  poolId: string,
): Promise<Result<PoolState, AppError>> {
  if (gateway.getLiquidityPool === undefined) {
    return err(
      new AppError('CHAIN', 'Liquidity pool lookup is not configured'),
    );
  }
  try {
    const record = await gateway.getLiquidityPool(poolId);
    if (record.liquidity_pool_id !== poolId) {
      return err(new AppError('VALIDATION', 'Pool id mismatch'));
    }
    return parsePoolState(record);
  } catch (error) {
    return err(new AppError('CHAIN', 'Failed to read liquidity pool', error));
  }
}

/** The account's LP share balance line for this pool, or null when none. */
export async function readLpSharesBalance(
  gateway: HorizonGateway,
  account: string,
  poolId: string,
): Promise<Result<string | null, AppError>> {
  try {
    const snapshot = await gateway.loadAccount(account);
    const line = snapshot.balances?.find(
      (balance) =>
        balance.asset_type === 'liquidity_pool_shares' &&
        balance.liquidity_pool_id === poolId,
    );
    return ok(line?.balance ?? null);
  } catch (error) {
    return err(new AppError('CHAIN', 'Failed to load LP account', error));
  }
}

function isPoolOp(operation: HorizonOperationRecord): boolean {
  return (
    operation.type === 'liquidity_pool_deposit' ||
    operation.type === 'liquidity_pool_withdraw'
  );
}

/** Normalized position: the account's LP share balance valued at pool state. */
export async function readPositions(input: {
  readonly gateway: HorizonGateway;
  readonly context: PoolMapContext;
  readonly account: string;
  readonly filter: ProviderFetchPositionsInput;
}): Promise<Result<ProviderPosition[], AppError>> {
  const { gateway, context, account, filter } = input;
  const pool = await readPoolState(gateway, context.poolId);
  if (!pool.ok) return pool;

  const shares = await readLpSharesBalance(gateway, account, context.poolId);
  if (!shares.ok) return shares;
  if (shares.value === null) return ok([]);

  const position = mapLpPosition({
    context,
    sharesBalance: shares.value,
    pool: pool.value,
  });
  if (!position.ok) return position;
  if (
    filter.investorId !== undefined &&
    position.value.investorId !== filter.investorId
  ) {
    return ok([]);
  }
  if (
    filter.productId !== undefined &&
    position.value.productId !== filter.productId
  ) {
    return ok([]);
  }
  return ok(position.value.sharesMinor > 0n ? [position.value] : []);
}

/** Normalized movements: this account's pool operations, newest first. */
export async function readTransactions(input: {
  readonly gateway: HorizonGateway;
  readonly context: PoolMapContext;
  readonly account: string;
  readonly filter: ProviderFetchTransactionsInput;
}): Promise<Result<ProviderTx[], AppError>> {
  const { gateway, context, account, filter } = input;
  if (filter.investorId !== undefined && filter.investorId !== context.investorId) {
    return ok([]);
  }
  if (filter.productId !== undefined && filter.productId !== context.poolId) {
    return ok([]);
  }
  if (filter.since !== undefined && Number.isNaN(Date.parse(filter.since))) {
    return err(new AppError('VALIDATION', `Invalid since: ${filter.since}`));
  }
  if (gateway.getAccountTransactions === undefined) {
    return err(
      new AppError('INTERNAL', 'Horizon transaction lookup is not configured'),
    );
  }
  if (gateway.getTransactionOperations === undefined) {
    return err(
      new AppError('CHAIN', 'Horizon operation lookup is not configured'),
    );
  }

  try {
    const recent = await gateway.getAccountTransactions(account, {
      limit: 100,
      order: 'desc',
    });
    const sinceMs = filter.since === undefined ? 0 : Date.parse(filter.since);
    const items: ProviderTx[] = [];

    for (const tx of recent) {
      if (tx.created_at === undefined || Date.parse(tx.created_at) < sinceMs) {
        continue;
      }
      const operations = await gateway.getTransactionOperations(tx.hash);
      for (const operation of operations) {
        if (!isPoolOp(operation) || operation.liquidity_pool_id !== context.poolId) {
          continue;
        }
        const mapped = mapPoolOperationTx({ context, operation, tx });
        if (!mapped.ok) return mapped;
        items.push(mapped.value);
      }
    }
    return ok(items);
  } catch (error) {
    if (error instanceof AppError) return err(error);
    return err(
      new AppError('CHAIN', 'Failed to read pool transactions', error),
    );
  }
}

/** Parse an executed pool operation's shares and cash amounts (bigint). */
export function parseExecutedAmounts(operation: {
  readonly type?: string;
  readonly shares?: string;
  readonly shares_received?: string;
  readonly reserves_deposited?: readonly { amount: string }[];
  readonly reserves_received?: readonly { amount: string }[];
}): Result<{ sharesMinor: bigint; amountMinor: bigint }, AppError> {
  const isDeposit = operation.type === 'liquidity_pool_deposit';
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
    return ok({ sharesMinor: parseUnits(shares), amountMinor: parseUnits(cash) });
  } catch (error) {
    return err(
      new AppError('VALIDATION', 'Pool operation has invalid amounts', error),
    );
  }
}
