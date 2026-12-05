import {
  AppError,
  parseUnits,
  type ChainPort,
  type Result,
  type Stroops,
  type TxStatus,
} from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { resolveLegErrorOutcome, type LegErrorOutcome } from './leg-outcome';

interface SetupInput {
  readonly found?: Result<string | null, AppError>;
  readonly status?: Result<TxStatus, AppError>;
}

function setup(input: SetupInput = {}) {
  const chain: Pick<ChainPort, 'findPaymentByMemo' | 'getTransactionStatus'> = {
    findPaymentByMemo: async () => input.found ?? { ok: true, value: null },
    getTransactionStatus: async () => input.status ?? { ok: true, value: 'pending' },
  };
  return {
    chain,
    context: {
      chain,
      source: 'source',
      memo: 'memo',
      expect: {
        counterparty: 'counterparty',
        asset: 'USDC',
        amount: parseUnits('1'),
      },
      recordedTxHash: 'tx',
    },
  };
}

function expectOutcome(
  outcome: Result<LegErrorOutcome, AppError>,
  expected: LegErrorOutcome,
): void {
  if (!outcome.ok) throw outcome.error;
  expect(outcome.value).toBe(expected);
}

describe('resolveLegErrorOutcome', () => {
  it('treats a verified memo match as found before classifying the error', async () => {
    const { context } = setup({ found: { ok: true, value: 'hash' } });
    const outcome = await resolveLegErrorOutcome(
      context,
      new AppError('CHAIN', 'submit failed'),
    );
    expectOutcome(outcome, 'found');
  });

  it('returns pre-submit for a VALIDATION error when no payment exists', async () => {
    const { context } = setup();
    const outcome = await resolveLegErrorOutcome(
      context,
      new AppError('VALIDATION', 'invalid payment'),
    );
    expectOutcome(outcome, 'pre-submit');
  });

  it('returns unknown for a CHAIN error without a recorded hash', async () => {
    const { context } = setup();
    const outcome = await resolveLegErrorOutcome(
      { ...context, recordedTxHash: null },
      new AppError('CHAIN', 'submit failed'),
    );
    expectOutcome(outcome, 'unknown');
  });

  it('returns confirmed-failed only when the recorded transaction failed', async () => {
    const { context } = setup({
      status: { ok: true, value: 'failed' },
    });
    const outcome = await resolveLegErrorOutcome(
      context,
      new AppError('CHAIN', 'submit failed'),
    );
    expectOutcome(outcome, 'confirmed-failed');
  });

  it('returns unknown while the recorded transaction is pending', async () => {
    const { context } = setup({
      status: { ok: true, value: 'pending' },
    });
    const outcome = await resolveLegErrorOutcome(
      context,
      new AppError('CHAIN', 'submit failed'),
    );
    expectOutcome(outcome, 'unknown');
  });

  it('fails closed when the memo lookup errors', async () => {
    const { context } = setup({
      found: { ok: false, error: new AppError('CHAIN', 'lookup failed') },
    });
    const outcome = await resolveLegErrorOutcome(
      context,
      new AppError('CHAIN', 'submit failed'),
    );
    expect(!outcome.ok && outcome.error.code).toBe('CHAIN');
  });
});
