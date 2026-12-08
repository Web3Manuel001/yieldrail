import { Keypair, type Transaction } from '@stellar/stellar-sdk';
import { parseUnits } from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { TESTNET_NETWORK_PASSPHRASE } from '../client';
import type {
  HorizonGateway,
  HorizonOperationRecord,
  HorizonTransactionRecord,
} from '../gateway';
import {
  liquidityPoolDeposit,
  type LiquidityPoolDepositInput,
} from './liquidity-pool-deposit';
import {
  liquidityPoolWithdraw,
  type LiquidityPoolWithdrawInput,
} from './liquidity-pool-withdraw';
import { memoValueForHorizon } from './memo';

const POOL_ID = 'ab'.repeat(32);
const FOREIGN_POOL_ID = 'cd'.repeat(32);

interface Recorded extends HorizonTransactionRecord {
  readonly successful: boolean;
  readonly source_account: string;
  readonly created_at: string;
  readonly operations: HorizonOperationRecord[];
}

function memoFields(transaction: Transaction): {
  memo_type: string;
  memo?: string;
} {
  const memo = transaction.memo;
  if (memo.type === 'none') return { memo_type: 'none' };
  if (memo.type === 'hash' || memo.type === 'return') {
    return {
      memo_type: memo.type,
      memo: Buffer.from(memo.value as Buffer).toString('base64'),
    };
  }
  return { memo_type: 'text', memo: String(memo.value) };
}

/** Map a submitted pool transaction to the Horizon wire records. */
function horizonOperations(
  transaction: Transaction,
  recordedPoolId?: string,
): HorizonOperationRecord[] {
  const operation = transaction.operations[0];
  if (operation === undefined) return [];
  if (operation.type === 'liquidityPoolDeposit') {
    return [
      {
        type: 'liquidity_pool_deposit',
        liquidity_pool_id: recordedPoolId ?? operation.liquidityPoolId,
        shares_received: '5.0000000',
        reserves_deposited: [
          { asset: 'A', amount: '10.0000000' },
          { asset: 'B', amount: '4.0000000' },
        ],
      },
    ];
  }
  if (operation.type === 'liquidityPoolWithdraw') {
    return [
      {
        type: 'liquidity_pool_withdraw',
        liquidity_pool_id: recordedPoolId ?? operation.liquidityPoolId,
        shares: operation.amount,
        reserves_received: [
          { asset: 'A', amount: '9.0000000' },
          { asset: 'B', amount: '3.0000000' },
        ],
      },
    ];
  }
  return [];
}

interface PoolGatewayOptions {
  /** Record the transaction, then fail the submit (response lost). */
  readonly loseResponse?: boolean;
  /** Record pool operations under a foreign pool id. */
  readonly recordedPoolId?: string;
}

function createPoolGateway(options: PoolGatewayOptions = {}) {
  const submitted: Transaction[] = [];
  const records: Recorded[] = [];

  const gateway: HorizonGateway = {
    loadAccount: async () => ({ sequenceNumber: () => '1' }),
    submitTransaction: async (transaction) => {
      submitted.push(transaction);
      const hash = `hash-${submitted.length}`;
      records.push({
        hash,
        successful: true,
        source_account: transaction.source,
        created_at: '2026-01-01T00:00:00.000Z',
        operations: horizonOperations(transaction, options.recordedPoolId),
        ...memoFields(transaction),
      });
      if (options.loseResponse === true) throw new Error('response lost');
      return { hash };
    },
    getAccountTransactions: async (account) =>
      records.filter((record) => record.source_account === account),
    getTransactionOperations: async (hash) =>
      records.find((record) => record.hash === hash)?.operations ?? [],
  };

  return { gateway, submitted, records };
}

function depositInput(signer: Keypair, memo: string): LiquidityPoolDepositInput {
  return {
    source: signer.publicKey(),
    signer,
    liquidityPoolId: POOL_ID,
    maxAmountA: parseUnits('10'),
    maxAmountB: parseUnits('4'),
    minPrice: '0.99',
    maxPrice: '1.01',
    memo,
  };
}

function withdrawInput(signer: Keypair, memo: string): LiquidityPoolWithdrawInput {
  return {
    source: signer.publicKey(),
    signer,
    liquidityPoolId: POOL_ID,
    shares: parseUnits('5'),
    minAmountA: parseUnits('8.9'),
    minAmountB: parseUnits('2.9'),
    memo,
  };
}

describe('liquidityPoolDeposit memo idempotency', () => {
  it('submits once and returns the same hash for a repeated memo', async () => {
    const { gateway, submitted } = createPoolGateway();
    const signer = Keypair.random();
    const input = depositInput(signer, 'sub-1:lp');

    const first = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      input,
    );
    const second = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      input,
    );
    if (!first.ok) throw first.error;
    if (!second.ok) throw second.error;

    expect(first.value.hash).toBe('hash-1');
    expect(second.value.hash).toBe('hash-1');
    expect(submitted).toHaveLength(1);
  });

  it('builds the deposit with integer amounts and price bounds', async () => {
    const { gateway, submitted } = createPoolGateway();
    const signer = Keypair.random();

    const result = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      depositInput(signer, 'sub-1:lp'),
    );
    if (!result.ok) throw result.error;

    const transaction = submitted[0];
    if (transaction === undefined) throw new Error('no transaction submitted');
    const operation = transaction.operations[0];
    if (operation === undefined || operation.type !== 'liquidityPoolDeposit') {
      throw new Error('expected a liquidity_pool_deposit operation');
    }
    expect(operation.liquidityPoolId).toBe(POOL_ID);
    expect(parseUnits(operation.maxAmountA)).toBe(parseUnits('10'));
    expect(parseUnits(operation.maxAmountB)).toBe(parseUnits('4'));
    expect(operation.minPrice).toBe('0.99');
    expect(operation.maxPrice).toBe('1.01');
    expect(transaction.memo.value).toBe('sub-1:lp');
  });

  it('does not reuse a memo verified against a different pool', async () => {
    const { gateway, submitted, records } = createPoolGateway();
    const signer = Keypair.random();
    const memo = 'sub-1:lp';
    records.push({
      hash: 'foreign-hash',
      successful: true,
      source_account: signer.publicKey(),
      created_at: '2026-01-01T00:00:00.000Z',
      operations: [
        {
          type: 'liquidity_pool_deposit',
          liquidity_pool_id: FOREIGN_POOL_ID,
          shares_received: '1.0000000',
          reserves_deposited: [{ asset: 'A', amount: '1.0000000' }],
        },
      ],
      ...memoValueForHorizon(memo),
    });

    const result = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      depositInput(signer, memo),
    );
    if (!result.ok) throw result.error;

    expect(result.value.hash).toBe('hash-1');
    expect(submitted).toHaveLength(1);
  });

  it('leaves a lost response resumable: CHAIN now, memo reuse on retry', async () => {
    const { gateway, submitted } = createPoolGateway({ loseResponse: true });
    const signer = Keypair.random();
    const input = depositInput(signer, 'sub-1:lp');

    const failed = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      input,
    );
    if (failed.ok) throw new Error('expected a chain error');
    expect(failed.error.code).toBe('CHAIN');
    expect(submitted).toHaveLength(1);

    // The leg is resumable: the retry finds the memo on chain and reuses it.
    const retried = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      input,
    );
    if (!retried.ok) throw retried.error;
    expect(retried.value.hash).toBe('hash-1');
    expect(submitted).toHaveLength(1);
  });

  it('fails validation before submitting on bad inputs', async () => {
    const { gateway, submitted } = createPoolGateway();
    const signer = Keypair.random();

    const badPool = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...depositInput(signer, 'k1'), liquidityPoolId: 'not-a-pool' },
    );
    expect(badPool.ok).toBe(false);
    if (badPool.ok) throw new Error('expected failure');
    expect(badPool.error.code).toBe('VALIDATION');

    const zeroAmount = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...depositInput(signer, 'k2'), maxAmountA: 0n },
    );
    expect(zeroAmount.ok).toBe(false);
    if (zeroAmount.ok) throw new Error('expected failure');
    expect(zeroAmount.error.code).toBe('VALIDATION');

    const badPrice = await liquidityPoolDeposit(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...depositInput(signer, 'k3'), minPrice: 'abc' },
    );
    expect(badPrice.ok).toBe(false);
    if (badPrice.ok) throw new Error('expected failure');
    expect(badPrice.error.code).toBe('VALIDATION');

    expect(submitted).toHaveLength(0);
  });

  it('returns CHAIN when the source transaction scan fails', async () => {
    const { gateway } = createPoolGateway();
    const failing: HorizonGateway = {
      ...gateway,
      getAccountTransactions: async () => {
        throw new Error('horizon down');
      },
    };

    const result = await liquidityPoolDeposit(
      failing,
      TESTNET_NETWORK_PASSPHRASE,
      depositInput(Keypair.random(), 'sub-1:lp'),
    );
    if (result.ok) throw new Error('expected a chain error');
    expect(result.error.code).toBe('CHAIN');
  });
});

describe('liquidityPoolWithdraw memo idempotency', () => {
  it('submits once and returns the same hash for a repeated memo', async () => {
    const { gateway, submitted } = createPoolGateway();
    const signer = Keypair.random();
    const input = withdrawInput(signer, 'red-1:lp');

    const first = await liquidityPoolWithdraw(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      input,
    );
    const second = await liquidityPoolWithdraw(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      input,
    );
    if (!first.ok) throw first.error;
    if (!second.ok) throw second.error;

    expect(first.value.hash).toBe('hash-1');
    expect(second.value.hash).toBe('hash-1');
    expect(submitted).toHaveLength(1);
  });

  it('builds the withdrawal with shares and minimum bounds', async () => {
    const { gateway, submitted } = createPoolGateway();
    const signer = Keypair.random();

    const result = await liquidityPoolWithdraw(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      withdrawInput(signer, 'red-1:lp'),
    );
    if (!result.ok) throw result.error;

    const transaction = submitted[0];
    if (transaction === undefined) throw new Error('no transaction submitted');
    const operation = transaction.operations[0];
    if (operation === undefined || operation.type !== 'liquidityPoolWithdraw') {
      throw new Error('expected a liquidity_pool_withdraw operation');
    }
    expect(operation.liquidityPoolId).toBe(POOL_ID);
    expect(parseUnits(operation.amount)).toBe(parseUnits('5'));
    expect(parseUnits(operation.minAmountA)).toBe(parseUnits('8.9'));
    expect(parseUnits(operation.minAmountB)).toBe(parseUnits('2.9'));
  });

  it('rejects non-positive shares and negative bounds before submitting', async () => {
    const { gateway, submitted } = createPoolGateway();
    const signer = Keypair.random();

    const noShares = await liquidityPoolWithdraw(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...withdrawInput(signer, 'k1'), shares: 0n },
    );
    expect(noShares.ok).toBe(false);
    if (noShares.ok) throw new Error('expected failure');
    expect(noShares.error.code).toBe('VALIDATION');

    const negative = await liquidityPoolWithdraw(
      gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...withdrawInput(signer, 'k2'), minAmountA: -1n },
    );
    expect(negative.ok).toBe(false);
    if (negative.ok) throw new Error('expected failure');
    expect(negative.error.code).toBe('VALIDATION');

    expect(submitted).toHaveLength(0);
  });
});
