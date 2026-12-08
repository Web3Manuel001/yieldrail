import {
  AppError,
  parseUnits,
  type ChainPort,
  type ClockPort,
  type EventBusPort,
  type InvestorLookupPort,
  type InvestorRepositoryPort,
  type LedgerPort,
  type NavPort,
  type Order,
  type OrderRepositoryPort,
  type Result,
  type Stroops,
  type TxStatus,
} from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { runRedeemSaga } from './redeem.saga';
import { returnUstbl } from './redeem.saga.compensation';
import { burn, payout } from './redeem.saga.legs';

const ORDER: Order = {
  id: 'order-1',
  idempotencyKey: 'key',
  kind: 'redeem',
  investorId: 'inv-1',
  productId: 'USTBL',
  status: 'PENDING',
  usdcAmountMinor: parseUnits('40'),
  sharesMinor: parseUnits('40'),
  navScaled: 10_000_000n,
  remainderMinor: 0n,
  collectTxHash: null,
  mintTxHash: null,
  refundTxHash: null,
  burnTxHash: null,
  payoutTxHash: null,
  createdAt: '2026-11-22T09:00:00.000Z',
  updatedAt: '2026-11-22T09:00:00.000Z',
};

function setup() {
  const state: {
    calls: number;
    status: Order['status'];
    patch: Record<string, string | null>;
  } = { calls: 0, status: 'PENDING', patch: {} };
  const orders: OrderRepositoryPort = {
    findById: async () => ({ ok: true, value: { ...ORDER, status: state.status } }),
    findByIdempotencyKey: async () => ({ ok: true, value: { ...ORDER, status: state.status } }),
    reserve: async () => ({ ok: true, value: { order: { ...ORDER, status: state.status }, created: false } }),
    updateStatus: async (id, next, patch = {}, expected) => {
      // Compare-and-set: only the runner holding the current status may advance.
      if (expected !== undefined && expected !== state.status) {
        return { ok: false, error: new AppError('CONFLICT', 'stale runner') };
      }
      state.calls += 1;
      state.status = next;
      state.patch = { ...state.patch, ...patch };
      return { ok: true, value: { ...ORDER, id, status: next, ...state.patch } };
    },
  };
  const chain = {
    getBalance: async (): Promise<Result<Stroops, AppError>> => ({ ok: true, value: parseUnits('100') }),
    submitPayment: async (): Promise<Result<string, AppError>> => ({ ok: true, value: 'tx' }),
    clawback: async (): Promise<Result<string, AppError>> => ({ ok: true, value: 'tx' }),
    getTransactionStatus: async (): Promise<Result<TxStatus, AppError>> => ({ ok: true, value: 'success' }),
    findPaymentByMemo: async (): Promise<Result<string | null, AppError>> => ({ ok: true, value: null }),
    streamPayments: () => ({ stop: () => undefined }),
    authorizeTrustline: async (): Promise<Result<string, AppError>> => ({ ok: true, value: 'tx' }),
  } satisfies ChainPort;
  const deps = {
    orders,
    chain,
    investors: {} as InvestorRepositoryPort,
    investorLookup: {} as InvestorLookupPort,
    nav: {} as NavPort,
    ledger: {
      postSubscribe: async () => ({ ok: true, value: undefined }),
      postRedeem: async () => ({ ok: true, value: undefined }),
      getPosition: async () => ({ ok: true, value: parseUnits('100') }),
    } as unknown as LedgerPort,
    events: {
      publish: async () => undefined,
    } as unknown as EventBusPort,
    clock: { now: () => new Date('2026-11-22T09:00:00.000Z') } satisfies ClockPort,
    issuerAddress: 'issuer',
  };
  return { deps, state };
}

describe('burn() never terminates on an unknown outcome', () => {
  it('returns CONFLICT without failing the order when the outcome scan itself fails', async () => {
    const { deps, state } = setup();
    let clawbacks = 0;
    deps.chain.findPaymentByMemo = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'scan failed'),
    });
    deps.chain.clawback = async () => {
      clawbacks += 1;
      return { ok: false, error: new AppError('CHAIN', 'transport timeout') };
    };

    const result = await burn(deps, ORDER, 'wallet', false);

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Clawback outcome is unknown; order is resumable',
    );
    // One clawback attempt; no status change, no FAILED, no compensation.
    expect(clawbacks).toBe(1);
    expect(state.calls).toBe(0);
    expect(state.patch.refundTxHash ?? null).toBeNull();
  });

  it('records the burn hash when the clawback is found on chain despite the error', async () => {
    const { deps, state } = setup();
    // The resolver's scan and the found-branch re-scan both see the landed
    // clawback, so the hash is recorded with a compare-and-set.
    deps.chain.findPaymentByMemo = async () => ({ ok: true, value: 'burn-tx' });
    deps.chain.clawback = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await burn(deps, ORDER, 'wallet', false);

    if (!result.ok) throw result.error;
    expect(result.value.status).toBe('BURNING');
    expect(result.value.burnTxHash).toBe('burn-tx');
    expect(state.patch.refundTxHash ?? null).toBeNull();
  });
});

describe('every failed chain lookup reads as CONFLICT 409', () => {
  const BURNING: Order = { ...ORDER, status: 'BURNING', burnTxHash: 'burn-tx' };
  const scanFailed = async (): Promise<Result<string | null, AppError>> => ({
    ok: false,
    error: new AppError('CHAIN', 'scan failed'),
  });

  it('burn(): the found-branch re-scan failing leaves the order untouched', async () => {
    const { deps, state } = setup();
    let scans = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      // The resolver's scan sees the landed clawback; the re-scan does not.
      if (scans === 1) return { ok: true, value: 'burn-tx' };
      return scanFailed();
    };
    deps.chain.clawback = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await burn(deps, ORDER, 'wallet', false);

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Clawback outcome is unknown; order is resumable',
    );
    expect(state.calls).toBe(0);
  });

  it('payout(): the outcome scan itself failing leaves the order untouched', async () => {
    const { deps, state } = setup();
    deps.chain.findPaymentByMemo = scanFailed;
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await payout(deps, BURNING, 'wallet');

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Payout outcome is unknown; order is resumable',
    );
    expect(state.calls).toBe(0);
  });

  it('payout(): the found-branch re-scan failing leaves the order untouched', async () => {
    const { deps, state } = setup();
    let scans = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      if (scans === 1) return { ok: true, value: 'payout-tx' };
      return scanFailed();
    };
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await payout(deps, BURNING, 'wallet');

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Payout outcome is unknown; order is resumable',
    );
    expect(state.calls).toBe(0);
  });

  it('returnUstbl(): the outcome scan itself failing suspends nothing', async () => {
    const { deps, state } = setup();
    deps.chain.findPaymentByMemo = scanFailed;
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await returnUstbl(
      deps,
      ORDER,
      'wallet',
      new AppError('CHAIN', 'payout failed'),
    );

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Return outcome is unknown; order is resumable',
    );
    // No REFUNDED, no SUSPENSE: the outcome never resolved.
    expect(state.calls).toBe(0);
  });

  it('returnUstbl(): the found-branch re-scan failing suspends nothing', async () => {
    const { deps, state } = setup();
    let scans = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      if (scans === 1) return { ok: true, value: 'return-tx' };
      return scanFailed();
    };
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await returnUstbl(
      deps,
      ORDER,
      'wallet',
      new AppError('CHAIN', 'payout failed'),
    );

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Return outcome is unknown; order is resumable',
    );
    expect(state.calls).toBe(0);
  });

  it('returnedOnChain(): the resume-guard scan failing advances nothing', async () => {
    const { deps, state } = setup();
    deps.chain.findPaymentByMemo = scanFailed;

    const result = await runRedeemSaga(deps, BURNING, 'wallet');

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Return outcome is unknown; order is resumable',
    );
    expect(state.calls).toBe(0);
  });
});
