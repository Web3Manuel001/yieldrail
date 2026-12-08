import { Keypair, type Transaction } from '@stellar/stellar-sdk';
import { parseUnits } from '@yieldrail/core';
import {
  TESTNET_NETWORK_PASSPHRASE,
  type HorizonGateway,
  type HorizonOperationRecord,
  type HorizonTransactionRecord,
} from '@yieldrail/stellar';
import { describe, expect, it } from 'vitest';

import { createStellarAmmProvider } from './amm.provider';

const POOL_ID = 'ab'.repeat(32);
const INVESTOR = 'inv-1';

interface AmmState {
  assetA: string;
  assetB: string;
  reserveA: string;
  reserveB: string;
  totalShares: string;
  lpBalance: string;
}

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

function horizonOperations(transaction: Transaction): HorizonOperationRecord[] {
  const operation = transaction.operations[0];
  if (operation === undefined) return [];
  if (operation.type === 'liquidityPoolDeposit') {
    return [
      {
        type: 'liquidity_pool_deposit',
        liquidity_pool_id: operation.liquidityPoolId,
        shares_received: '5.0000000',
        reserves_deposited: [
          { asset: 'USDC:issuer', amount: '10.0000000' },
          { asset: 'USTBL:issuer', amount: '4.0000000' },
        ],
      },
    ];
  }
  if (operation.type === 'liquidityPoolWithdraw') {
    return [
      {
        type: 'liquidity_pool_withdraw',
        liquidity_pool_id: operation.liquidityPoolId,
        shares: operation.amount,
        reserves_received: [{ asset: 'USDC:issuer', amount: '9.0000000' }],
      },
    ];
  }
  return [];
}

function createAmmGateway(state: AmmState, loseResponse = false) {
  const submitted: Transaction[] = [];
  const records: Recorded[] = [];

  const gateway: HorizonGateway = {
    loadAccount: async () => ({
      sequenceNumber: () => '1',
      balances: [
        {
          asset_type: 'liquidity_pool_shares',
          liquidity_pool_id: POOL_ID,
          balance: state.lpBalance,
        },
      ],
    }),
    getLiquidityPool: async (poolId) => ({
      liquidity_pool_id: poolId,
      reserves: [
        { asset: state.assetA, amount: state.reserveA },
        { asset: state.assetB, amount: state.reserveB },
      ],
      total_shares: state.totalShares,
      fee_bp: 30,
    }),
    submitTransaction: async (transaction) => {
      submitted.push(transaction);
      const hash = `hash-${submitted.length}`;
      records.push({
        hash,
        successful: true,
        source_account: transaction.source,
        created_at: '2026-01-01T00:00:00.000Z',
        operations: horizonOperations(transaction),
        ...memoFields(transaction),
      });
      if (loseResponse) throw new Error('response lost');
      return { hash };
    },
    getAccountTransactions: async (account) =>
      records.filter((record) => record.source_account === account),
    getTransactionOperations: async (hash) =>
      records.find((record) => record.hash === hash)?.operations ?? [],
  };

  return { gateway, submitted, records };
}

function defaultState(): AmmState {
  return {
    assetA: 'USDC:GUSDCISSUER',
    assetB: 'USTBL:GUSTBLISSUER',
    reserveA: '100.0000001',
    reserveB: '100.0000000',
    totalShares: '40.0000000',
    lpBalance: '3.0000000',
  };
}

function createProvider(state: AmmState = defaultState(), loseResponse = false) {
  const signer = Keypair.random();
  const { gateway, submitted, records } = createAmmGateway(state, loseResponse);
  const provider = createStellarAmmProvider({
    gateway,
    networkPassphrase: TESTNET_NETWORK_PASSPHRASE,
    signer,
    poolId: POOL_ID,
    investorId: INVESTOR,
  });
  return { provider, signer, submitted, records };
}

describe('stellar AMM provider (real chain adapter)', () => {
  it('reports a real product with the floored pool NAV, never simulated', async () => {
    const { provider } = createProvider();

    expect(provider.id).toBe('stellar-amm');
    expect(provider.simulated).toBe(false);

    const products = await provider.listProducts();
    if (!products.ok) throw products.error;
    expect(products.value).toHaveLength(1);
    const product = products.value[0];
    if (product === undefined) throw new Error('no product');
    expect(product.providerId).toBe('stellar-amm');
    expect(product.productId).toBe(POOL_ID);
    expect(product.simulated).toBe(false);
    // Par-summed pool value 100.0000001 + 100 = 200.0000001 ÷ 40
    // = 5.0000000025 per share -> floored to 5.0000000
    expect(product.navMinor).toBe(parseUnits('5'));
  });

  it('maps the LP share balance to a position valued at pool state', async () => {
    const { provider } = createProvider();

    const positions = await provider.fetchPositions();
    if (!positions.ok) throw positions.error;
    expect(positions.value).toHaveLength(1);
    expect(positions.value[0]).toEqual({
      providerId: 'stellar-amm',
      investorId: INVESTOR,
      productId: POOL_ID,
      sharesMinor: parseUnits('3'),
      // Par-summed pool value 100.0000001 + 100 = 200.0000001;
      // 3/40 of that = 15.0000000075 -> floor 15.0 (reserve A alone
      // would wrongly say 7.5)
      valueMinor: parseUnits('15'),
      simulated: false,
    });

    const foreign = await provider.fetchPositions({ investorId: 'other' });
    if (!foreign.ok) throw foreign.error;
    expect(foreign.value).toEqual([]);
  });

  it('rejects a pool that is not a USD-stable pair with VALIDATION', async () => {
    const state = defaultState();
    state.assetA = 'XLM';
    const { provider, submitted } = createProvider(state);

    const products = await provider.listProducts();
    expect(products.ok).toBe(false);
    if (products.ok) throw new Error('expected a failure');
    expect(products.error.code).toBe('VALIDATION');

    const positions = await provider.fetchPositions();
    expect(positions.ok).toBe(false);
    if (positions.ok) throw new Error('expected a failure');
    expect(positions.error.code).toBe('VALIDATION');

    // Nothing is ever submitted against a pool we cannot value.
    expect(submitted).toHaveLength(0);
  });

  it('subscribes idempotently by memo: one deposit, one result on replay', async () => {
    const { provider, submitted } = createProvider();
    const input = {
      investorId: INVESTOR,
      productId: POOL_ID,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'sub-1:lp',
    };

    const first = await provider.subscribe(input);
    const replay = await provider.subscribe(input);
    if (!first.ok) throw first.error;
    if (!replay.ok) throw replay.error;

    expect(replay.value).toEqual(first.value);
    expect(first.value.txId).toBe('hash-1');
    expect(first.value.sharesMinor).toBe(parseUnits('5'));
    expect(first.value.simulated).toBe(false);
    expect(submitted).toHaveLength(1);
  });

  it('rejects the same idempotency key with different inputs as CONFLICT', async () => {
    const { provider, submitted } = createProvider();

    const first = await provider.subscribe({
      investorId: INVESTOR,
      productId: POOL_ID,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'sub-shared',
    });
    if (!first.ok) throw first.error;

    const conflicting = await provider.subscribe({
      investorId: INVESTOR,
      productId: POOL_ID,
      amountMinor: parseUnits('11'),
      idempotencyKey: 'sub-shared',
    });
    if (conflicting.ok) throw new Error('expected a failure');
    expect(conflicting.error.code).toBe('CONFLICT');
    expect(submitted).toHaveLength(1);
  });

  it('rejects foreign investors, unknown products, and zero amounts', async () => {
    const { provider, submitted } = createProvider();

    const foreign = await provider.subscribe({
      investorId: 'other',
      productId: POOL_ID,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'k1',
    });
    if (foreign.ok) throw new Error('expected a failure');
    expect(foreign.error.code).toBe('VALIDATION');

    const unknown = await provider.subscribe({
      investorId: INVESTOR,
      productId: 'nope',
      amountMinor: parseUnits('10'),
      idempotencyKey: 'k2',
    });
    if (unknown.ok) throw new Error('expected a failure');
    expect(unknown.error.code).toBe('NOT_FOUND');

    const zero = await provider.subscribe({
      investorId: INVESTOR,
      productId: POOL_ID,
      amountMinor: 0n,
      idempotencyKey: 'k3',
    });
    if (zero.ok) throw new Error('expected a failure');
    expect(zero.error.code).toBe('VALIDATION');

    expect(submitted).toHaveLength(0);
  });

  it('redeems LP shares for reserves, idempotently by memo', async () => {
    const state = defaultState();
    state.lpBalance = '5.0000000';
    const { provider, submitted } = createProvider(state);
    const input = {
      investorId: INVESTOR,
      productId: POOL_ID,
      sharesMinor: parseUnits('2'),
      idempotencyKey: 'red-1:lp',
    };

    const first = await provider.redeem(input);
    const replay = await provider.redeem(input);
    if (!first.ok) throw first.error;
    if (!replay.ok) throw replay.error;

    expect(replay.value).toEqual(first.value);
    expect(first.value.txId).toBe('hash-1');
    expect(first.value.amountMinor).toBe(parseUnits('9'));
    expect(first.value.simulated).toBe(false);
    expect(submitted).toHaveLength(1);
  });

  it('rejects a redemption larger than the LP balance before submitting', async () => {
    const { provider, submitted } = createProvider();

    const result = await provider.redeem({
      investorId: INVESTOR,
      productId: POOL_ID,
      sharesMinor: parseUnits('4'),
      idempotencyKey: 'red-over',
    });
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.code).toBe('VALIDATION');
    expect(submitted).toHaveLength(0);
  });

  it('maps executed pool operations to normalized transactions', async () => {
    const state = defaultState();
    state.lpBalance = '5.0000000';
    const { provider } = createProvider(state);

    const subscribed = await provider.subscribe({
      investorId: INVESTOR,
      productId: POOL_ID,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'sub-tx',
    });
    if (!subscribed.ok) throw subscribed.error;
    const redeemed = await provider.redeem({
      investorId: INVESTOR,
      productId: POOL_ID,
      sharesMinor: parseUnits('2'),
      idempotencyKey: 'red-tx',
    });
    if (!redeemed.ok) throw redeemed.error;

    const txs = await provider.fetchTransactions();
    if (!txs.ok) throw txs.error;
    expect(txs.value).toHaveLength(2);
    expect(txs.value[0]).toEqual({
      providerId: 'stellar-amm',
      txId: 'hash-1',
      kind: 'subscribe',
      investorId: INVESTOR,
      productId: POOL_ID,
      amountMinor: parseUnits('10'),
      sharesMinor: parseUnits('5'),
      occurredAt: '2026-01-01T00:00:00.000Z',
      simulated: false,
    });
    expect(txs.value[1]?.kind).toBe('redeem');
    expect(txs.value[1]?.amountMinor).toBe(parseUnits('9'));

    const future = await provider.fetchTransactions({
      since: '2027-01-01T00:00:00.000Z',
    });
    if (!future.ok) throw future.error;
    expect(future.value).toEqual([]);
  });

  it('recovers a lost submit response from the memo (never double-deposits)', async () => {
    const { provider, submitted } = createProvider(defaultState(), true);

    const result = await provider.subscribe({
      investorId: INVESTOR,
      productId: POOL_ID,
      amountMinor: parseUnits('10'),
      idempotencyKey: 'sub-lost',
    });
    if (!result.ok) throw result.error;

    expect(result.value.txId).toBe('hash-1');
    expect(result.value.sharesMinor).toBe(parseUnits('5'));
    expect(submitted).toHaveLength(1);
  });
});
