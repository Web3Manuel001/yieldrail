import { Keypair, Operation, type Transaction } from '@stellar/stellar-sdk';
import { AppError, parseUnits, type Result } from '@yieldrail/core';
import { describe, expect, it } from 'vitest';

import { TESTNET_NETWORK_PASSPHRASE } from '../client';
import type { HorizonGateway, HorizonOperationRecord, HorizonTransactionRecord } from '../gateway';
import { clawback } from './clawback';

interface Recorded extends HorizonTransactionRecord {
  readonly successful: boolean;
  readonly source_account: string;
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
  return { memo_type: memo.type, memo: String(memo.value) };
}

function createGateway() {
  const submitted: Transaction[] = [];
  const records: Recorded[] = [];
  const gateway: HorizonGateway = {
    loadAccount: async () => ({ sequenceNumber: () => '123456789' }),
    submitTransaction: async (transaction) => {
      submitted.push(transaction);
      const hash = `hash-${submitted.length}`;
      const operation = transaction.operations[0] as Operation.Clawback;
      records.push({
        hash,
        successful: true,
        source_account: transaction.source,
        operations: [{
          type: 'clawback',
          from: operation.from,
          asset_code: operation.asset.code,
          asset_issuer: operation.asset.issuer,
          amount: operation.amount,
        }],
        ...memoFields(transaction),
      });
      return { hash };
    },
    getAccountTransactions: async (account) =>
      records.filter((record) => record.source_account === account),
    getTransactionOperations: async (hash) =>
      records.find((record) => record.hash === hash)?.operations ?? [],
  };

  return { gateway, submitted, records };
}

function expectError(result: Result<unknown, AppError>, code: string): void {
  if (result.ok) throw new Error('expected operation to fail');
  expect(result.error.code).toBe(code);
}

describe('clawback', () => {
  it('submits a clawback signed by the asset issuer', async () => {
    const issuer = Keypair.random();
    const holder = Keypair.random();
    const mock = createGateway();
    const amount = parseUnits('12.5');

    const result = await clawback(
      mock.gateway,
      TESTNET_NETWORK_PASSPHRASE,
      {
        issuer: issuer.publicKey(),
        signer: issuer,
        from: holder.publicKey(),
        assetCode: 'USTBL',
        amount,
      },
    );

    if (!result.ok) throw result.error;
    expect(result.value).toEqual({
      hash: 'hash-1',
      from: holder.publicKey(),
      assetCode: 'USTBL',
      amount,
    });

    const transaction = mock.submitted[0];
    if (transaction === undefined) throw new Error('no transaction submitted');
    expect(transaction.source).toBe(issuer.publicKey());
    expect(transaction.signatures).toHaveLength(1);

    const operation = transaction.operations[0] as Operation.Clawback;
    expect(operation.type).toBe('clawback');
    expect(operation.from).toBe(holder.publicKey());
    expect(operation.amount).toBe('12.5000000');
    expect(operation.asset.code).toBe('USTBL');
    expect(operation.asset.issuer).toBe(issuer.publicKey());
  });

  it('reuses a successful transaction with the same memo', async () => {
    const { gateway, submitted } = createGateway();
    const issuer = Keypair.random();
    const holder = Keypair.random();
    const input = {
      issuer: issuer.publicKey(),
      signer: issuer,
      from: holder.publicKey(),
      assetCode: 'USTBL',
      amount: parseUnits('1'),
      memo: 'order-1:burn',
    };

    const first = await clawback(gateway, TESTNET_NETWORK_PASSPHRASE, input);
    const second = await clawback(gateway, TESTNET_NETWORK_PASSPHRASE, input);
    if (!first.ok) throw first.error;
    if (!second.ok) throw second.error;

    expect(first.value.hash).toBe('hash-1');
    expect(second.value.hash).toBe('hash-1');
    expect(submitted).toHaveLength(1);
  });

  it('rejects a signer that is not the issuer', async () => {
    const issuer = Keypair.random();
    const mock = createGateway();

    const result = await clawback(
      mock.gateway,
      TESTNET_NETWORK_PASSPHRASE,
      {
        issuer: issuer.publicKey(),
        signer: Keypair.random(),
        from: Keypair.random().publicKey(),
        assetCode: 'USTBL',
        amount: parseUnits('1'),
      },
    );

    expectError(result, 'VALIDATION');
    expect(mock.submitted).toHaveLength(0);
  });

  it('rejects invalid sources, non-positive amounts, and assets', async () => {
    const issuer = Keypair.random();
    const mock = createGateway();
    const common = {
      issuer: issuer.publicKey(),
      signer: issuer,
      from: Keypair.random().publicKey(),
      assetCode: 'USTBL',
      amount: parseUnits('1'),
    };

    const badSource = await clawback(
      mock.gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...common, from: 'GNOTAVALIDSOURCE' },
    );
    const zero = await clawback(
      mock.gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...common, amount: parseUnits('0') },
    );
    const badAsset = await clawback(
      mock.gateway,
      TESTNET_NETWORK_PASSPHRASE,
      { ...common, assetCode: 'THIS-CODE-IS-TOO-LONG' },
    );

    for (const result of [badSource, zero, badAsset]) {
      expectError(result, 'VALIDATION');
    }
    expect(mock.submitted).toHaveLength(0);
  });

  it('converts a submission failure into a CHAIN error', async () => {
    const issuer = Keypair.random();

    const result = await clawback(
      {
        loadAccount: async () => ({ sequenceNumber: () => '1' }),
        submitTransaction: async () => {
          throw new Error('horizon down');
        },
      },
      TESTNET_NETWORK_PASSPHRASE,
      {
        issuer: issuer.publicKey(),
        signer: issuer,
        from: Keypair.random().publicKey(),
        assetCode: 'USTBL',
        amount: parseUnits('1'),
      },
    );

    expectError(result, 'CHAIN');
  });
});
