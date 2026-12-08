import { parseUnits } from '@yieldrail/core';
import type {
  HorizonOperationRecord,
  HorizonTransactionRecord,
  LiquidityPoolRecord,
} from '@yieldrail/stellar';
import { describe, expect, it } from 'vitest';

import { mapLpPosition, mapPoolOperationTx, parsePoolState, type PoolMapContext } from './map';
import { USD_STABLE_PAR_NUMERAIRE } from './pool-nav';

const POOL_ID = 'ab'.repeat(32);

const CONTEXT: PoolMapContext = {
  providerId: 'stellar-amm',
  poolId: POOL_ID,
  investorId: 'inv-1',
  numeraire: USD_STABLE_PAR_NUMERAIRE,
};

function poolRecord(overrides: Partial<LiquidityPoolRecord> = {}): LiquidityPoolRecord {
  return {
    liquidity_pool_id: POOL_ID,
    reserves: [
      { asset: 'USDC:issuer', amount: '100.0000001' },
      { asset: 'USTBL:issuer', amount: '40.0000000' },
    ],
    total_shares: '40.0000000',
    fee_bp: 30,
    ...overrides,
  };
}

function txRecord(overrides: Partial<HorizonTransactionRecord> = {}): HorizonTransactionRecord {
  return {
    hash: 'hash-1',
    successful: true,
    source_account: 'GEXAMPLE',
    created_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('parsePoolState', () => {
  it('parses a pool record into integer state', () => {
    const result = parsePoolState(poolRecord());
    if (!result.ok) throw result.error;
    expect(result.value).toEqual({
      assetA: 'USDC:issuer',
      assetB: 'USTBL:issuer',
      reserveA: parseUnits('100.0000001'),
      reserveB: parseUnits('40'),
      totalShares: parseUnits('40'),
    });
  });

  it('rejects pools without two reserves, without shares, or with junk', () => {
    const oneReserve = parsePoolState(
      poolRecord({ reserves: [{ asset: 'A', amount: '1' }] }),
    );
    expect(oneReserve.ok).toBe(false);
    if (oneReserve.ok) throw new Error('expected failure');
    expect(oneReserve.error.code).toBe('VALIDATION');

    const noShares = parsePoolState(poolRecord({ total_shares: '0' }));
    expect(noShares.ok).toBe(false);
    if (noShares.ok) throw new Error('expected failure');
    expect(noShares.error.code).toBe('VALIDATION');

    const junk = parsePoolState(
      poolRecord({
        reserves: [
          { asset: 'A', amount: 'abc' },
          { asset: 'B', amount: '1' },
        ],
      }),
    );
    expect(junk.ok).toBe(false);
    if (junk.ok) throw new Error('expected failure');
    expect(junk.error.code).toBe('VALIDATION');
  });
});

describe('mapPoolOperationTx (normalized mapping)', () => {
  const deposit: HorizonOperationRecord = {
    type: 'liquidity_pool_deposit',
    liquidity_pool_id: POOL_ID,
    shares_received: '5.0000000',
    reserves_deposited: [
      { asset: 'USDC:issuer', amount: '10.0000000' },
      { asset: 'USTBL:issuer', amount: '4.0000000' },
    ],
  };

  const withdraw: HorizonOperationRecord = {
    type: 'liquidity_pool_withdraw',
    liquidity_pool_id: POOL_ID,
    shares: '2.0000000',
    reserves_received: [{ asset: 'USDC:issuer', amount: '9.0000000' }],
  };

  it('maps a deposit to a normalized subscribe movement', () => {
    const result = mapPoolOperationTx({
      context: CONTEXT,
      operation: deposit,
      tx: txRecord(),
    });
    if (!result.ok) throw result.error;
    expect(result.value).toEqual({
      providerId: 'stellar-amm',
      txId: 'hash-1',
      kind: 'subscribe',
      investorId: 'inv-1',
      productId: POOL_ID,
      amountMinor: parseUnits('10'),
      sharesMinor: parseUnits('5'),
      occurredAt: '2026-01-01T00:00:00.000Z',
      simulated: false,
    });
  });

  it('maps a withdrawal to a normalized redeem movement', () => {
    const result = mapPoolOperationTx({
      context: CONTEXT,
      operation: withdraw,
      tx: txRecord(),
    });
    if (!result.ok) throw result.error;
    expect(result.value.kind).toBe('redeem');
    expect(result.value.amountMinor).toBe(parseUnits('9'));
    expect(result.value.sharesMinor).toBe(parseUnits('2'));
    expect(result.value.simulated).toBe(false);
  });

  it('rejects foreign pools, non-pool ops, and missing instants', () => {
    const foreign = mapPoolOperationTx({
      context: CONTEXT,
      operation: { ...deposit, liquidity_pool_id: 'cd'.repeat(32) },
      tx: txRecord(),
    });
    expect(foreign.ok).toBe(false);
    if (foreign.ok) throw new Error('expected failure');
    expect(foreign.error.code).toBe('VALIDATION');

    const notPool = mapPoolOperationTx({
      context: CONTEXT,
      operation: { type: 'payment', amount: '1.0000000' },
      tx: txRecord(),
    });
    expect(notPool.ok).toBe(false);
    if (notPool.ok) throw new Error('expected failure');
    expect(notPool.error.code).toBe('VALIDATION');

    const noInstant = mapPoolOperationTx({
      context: CONTEXT,
      operation: deposit,
      tx: { hash: 'hash-1', successful: true, source_account: 'GEXAMPLE' },
    });
    expect(noInstant.ok).toBe(false);
    if (noInstant.ok) throw new Error('expected failure');
    expect(noInstant.error.code).toBe('VALIDATION');
  });

  it('rejects an operation missing executed amounts', () => {
    const result = mapPoolOperationTx({
      context: CONTEXT,
      operation: { type: 'liquidity_pool_deposit', liquidity_pool_id: POOL_ID },
      tx: txRecord(),
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.error.code).toBe('VALIDATION');
  });
});

describe('mapLpPosition', () => {
  it('maps an LP share balance to a position valued at pool state', () => {
    const state = parsePoolState(poolRecord());
    if (!state.ok) throw state.error;

    const result = mapLpPosition({
      context: CONTEXT,
      sharesBalance: '3.0000000',
      pool: state.value,
    });
    if (!result.ok) throw result.error;
    expect(result.value).toEqual({
      providerId: 'stellar-amm',
      investorId: 'inv-1',
      productId: POOL_ID,
      sharesMinor: parseUnits('3'),
      // Par-summed pool value 100.0000001 + 40 = 140.0000001;
      // 3/40 of that = 10.5000000075 -> floor 10.5
      valueMinor: 105_000_000n,
      simulated: false,
    });
  });

  it('rejects a pool that is not a USD-stable pair (never values it at par)', () => {
    const state = parsePoolState(
      poolRecord({
        reserves: [
          { asset: 'XLM', amount: '100.0000000' },
          { asset: 'USDC:issuer', amount: '100.0000000' },
        ],
      }),
    );
    if (!state.ok) throw state.error;

    const result = mapLpPosition({
      context: CONTEXT,
      sharesBalance: '3.0000000',
      pool: state.value,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected a failure');
    expect(result.error.code).toBe('VALIDATION');
  });

  it('rejects an unparsable share balance', () => {
    const state = parsePoolState(poolRecord());
    if (!state.ok) throw state.error;

    const result = mapLpPosition({
      context: CONTEXT,
      sharesBalance: 'junk',
      pool: state.value,
    });
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('expected failure');
    expect(result.error.code).toBe('VALIDATION');
  });
});
