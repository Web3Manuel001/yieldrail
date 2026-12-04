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

import { runSubscribeSaga } from './subscribe.saga';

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
    findById: () => ({ ok: true, value: { ...ORDER, status: state.status } }),
    findByIdempotencyKey: () => ({ ok: true, value: { ...ORDER, status: state.status } }),
    reserve: () => ({ ok: true, value: { order: { ...ORDER, status: state.status }, created: false } }),
    updateStatus: (id, next, patch = {}, expected) => {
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
      postSubscribe: () => ({ ok: true, value: undefined }),
      postRedeem: () => ({ ok: true, value: undefined }),
      getPosition: () => ({ ok: true, value: parseUnits('100') }),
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
