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

import { refund } from './subscribe.saga.compensation';
import { recordedLeg } from './subscribe.saga.leg';
import { runSubscribeSaga } from './subscribe.saga';
import { collect } from './subscribe.collect';
import { mint } from './subscribe.mint';

const ORDER: Order = {
  id: 'order-1',
  idempotencyKey: 'key',
  kind: 'subscribe',
  investorId: 'inv-1',
  productId: 'USTBL',
  status: 'PENDING',
  usdcAmountMinor: parseUnits('100'),
  sharesMinor: parseUnits('100'),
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

function setup(status: Order['status'] = 'PENDING') {
  const state: {
    calls: number;
    status: Order['status'];
    patch: Record<string, string | null>;
  } = { calls: 0, status, patch: {} };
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

describe('runSubscribeSaga status compare-and-set', () => {
  it('returns CONFLICT without advancing when another runner changed the order', async () => {
    const { deps, state } = setup('COLLECTING');
    const stale = { ...ORDER, status: 'PENDING' as const };

    const result = await runSubscribeSaga(deps, stale, 'wallet');

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(state.calls).toBe(0);
  });

  it('advances the order through settlement when the runner holds the expected status', async () => {
    const { deps, state } = setup();
    const result = await runSubscribeSaga(deps, ORDER, 'wallet');

    if (!result.ok) throw result.error;
    expect(result.value.order.status).toBe('SETTLED');
    expect(state.calls).toBeGreaterThan(0);
  });
});

describe('mint() never refunds on an unknown outcome', () => {
  const COLLECTING: Order = {
    ...ORDER,
    status: 'COLLECTING',
    collectTxHash: 'collect-tx',
  };

  it('returns CONFLICT without refunding when the outcome scan itself fails', async () => {
    const { deps, state } = setup('COLLECTING');
    let scans = 0;
    let submits = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      // The prior-refund guard reads cleanly; the outcome scan does not.
      if (scans === 1) return { ok: true, value: null };
      return { ok: false, error: new AppError('CHAIN', 'scan failed') };
    };
    deps.chain.submitPayment = async () => {
      submits += 1;
      return { ok: false, error: new AppError('CHAIN', 'transport timeout') };
    };

    const result = await mint(deps, COLLECTING, 'wallet');

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'mint outcome unknown; order remains resumable',
    );
    // One submission — the failed mint. No refund was attempted, and the
    // order was not advanced or compensated.
    expect(submits).toBe(1);
    expect(state.calls).toBe(0);
  });

  it('returns CONFLICT without refunding when the landed-mint re-scan fails', async () => {
    const { deps, state } = setup('COLLECTING');
    let scans = 0;
    let submits = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      if (scans === 1) return { ok: true, value: null }; // prior-refund guard
      if (scans === 2) return { ok: true, value: 'mint-tx' }; // mint landed
      return { ok: false, error: new AppError('CHAIN', 'scan failed') };
    };
    deps.chain.submitPayment = async () => {
      submits += 1;
      return { ok: false, error: new AppError('CHAIN', 'transport timeout') };
    };

    const result = await mint(deps, COLLECTING, 'wallet');

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'mint outcome unknown; order remains resumable',
    );
    expect(submits).toBe(1);
    expect(state.calls).toBe(0);
  });

  it('records the mint hash when the mint is found on chain despite the error', async () => {
    const { deps, state } = setup('COLLECTING');
    let scans = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      if (scans === 1) return { ok: true, value: null }; // prior-refund guard
      return { ok: true, value: 'mint-tx' }; // mint landed
    };
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await mint(deps, COLLECTING, 'wallet');

    if (!result.ok) throw result.error;
    expect(result.value.status).toBe('MINTING');
    expect(result.value.mintTxHash).toBe('mint-tx');
    expect(state.patch.refundTxHash ?? null).toBeNull();
  });
});

describe('every failed chain lookup reads as CONFLICT 409', () => {
  const scanFailed = async (): Promise<Result<string | null, AppError>> => ({
    ok: false,
    error: new AppError('CHAIN', 'scan failed'),
  });

  it('collect(): the found-branch re-scan failing leaves the order untouched', async () => {
    const { deps, state } = setup();
    let scans = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      // The resolver's scan sees the landed collect; the re-scan does not.
      if (scans === 1) return { ok: true, value: 'collect-tx' };
      return scanFailed();
    };
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await collect(deps, ORDER, 'wallet', false);

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Collect outcome is unknown; order is resumable',
    );
    expect(state.calls).toBe(0);
  });

  it('mint(): the prior-refund scan failing never submits the mint', async () => {
    const { deps, state } = setup('COLLECTING');
    let submits = 0;
    deps.chain.findPaymentByMemo = scanFailed;
    deps.chain.submitPayment = async () => {
      submits += 1;
      return { ok: true, value: 'tx' };
    };

    const result = await mint(
      deps,
      { ...ORDER, status: 'COLLECTING', collectTxHash: 'collect-tx' },
      'wallet',
    );

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Refund outcome is unknown; order is resumable',
    );
    // The scan failed, so minting blind was never attempted.
    expect(submits).toBe(0);
    expect(state.calls).toBe(0);
  });

  it('refund(): the outcome scan itself failing suspends nothing', async () => {
    const { deps, state } = setup('MINTING');
    deps.chain.findPaymentByMemo = scanFailed;
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await refund(
      deps,
      ORDER,
      'wallet',
      new AppError('CHAIN', 'mint failed'),
    );

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Refund outcome is unknown; order is resumable',
    );
    // No REFUNDED, no SUSPENSE: the outcome never resolved.
    expect(state.calls).toBe(0);
  });

  it('refund(): the found-branch re-scan failing suspends nothing', async () => {
    const { deps, state } = setup('MINTING');
    let scans = 0;
    deps.chain.findPaymentByMemo = async () => {
      scans += 1;
      if (scans === 1) return { ok: true, value: 'refund-tx' };
      return scanFailed();
    };
    deps.chain.submitPayment = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'transport timeout'),
    });

    const result = await refund(
      deps,
      ORDER,
      'wallet',
      new AppError('CHAIN', 'mint failed'),
    );

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Refund outcome is unknown; order is resumable',
    );
    expect(state.calls).toBe(0);
  });

  it('recordedLeg(): the status lookup failing waits for no decision', async () => {
    const { deps } = setup();
    deps.chain.getTransactionStatus = async () => ({
      ok: false,
      error: new AppError('CHAIN', 'status unavailable'),
    });

    const result = await recordedLeg(deps.chain, 'tx-9', 'burn');

    expect(!result.ok && result.error.code).toBe('CONFLICT');
    expect(!result.ok && result.error.message).toBe(
      'Transaction status lookup failed; order is resumable',
    );
  });
});
