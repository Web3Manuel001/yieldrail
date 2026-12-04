import {
  Account,
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import {
  AppError,
  err,
  formatUnits,
  ok,
  type Result,
  type Stroops,
} from '@yieldrail/core';

import type { HorizonGateway } from '../gateway';
import { isValidPublicKey } from '../keypairs';
import { findSuccessfulPaymentByMemo } from './find-memo-payment';
import { memoFor } from './memo';

export interface ClawbackInput {
  /** The asset issuer; also the transaction source and signer. */
  issuer: string;
  signer: Keypair;
  /** Account whose asset balance is clawed back. */
  from: string;
  assetCode: string;
  amount: Stroops;
  /** Optional idempotency memo; a matching successful tx is reused. */
  memo?: string;
}

export interface ClawbackResult {
  readonly hash: string;
  readonly from: string;
  readonly assetCode: string;
  readonly amount: Stroops;
}

/**
 * Claw back an asset balance. Stellar requires the asset issuer to sign.
 * When a memo is supplied the operation is idempotent: a prior successful
 * source+memo transaction is returned instead of clawing back twice.
 */
export async function clawback(
  gateway: HorizonGateway,
  networkPassphrase: string,
  input: ClawbackInput,
): Promise<Result<ClawbackResult, AppError>> {
  if (input.signer.publicKey() !== input.issuer) {
    return err(
      new AppError('VALIDATION', 'Clawback signer does not match the asset issuer'),
    );
  }

  if (!isValidPublicKey(input.from)) {
    return err(new AppError('VALIDATION', 'Invalid clawback source'));
  }

  if (input.amount <= 0n) {
    return err(new AppError('VALIDATION', 'Clawback amount must be positive'));
  }

  let asset: Asset;
  try {
    // Constructing the Asset validates both the code and the issuer address.
    asset = new Asset(input.assetCode, input.issuer);
  } catch (error) {
    return err(
      new AppError('VALIDATION', 'Invalid asset code or issuer', error),
    );
  }

  const memo = input.memo?.trim();
  const hasMemo = memo !== undefined && memo !== '';

  if (hasMemo) {
    const existing = await findSuccessfulPaymentByMemo(
      gateway,
      input.issuer,
      memo,
      {
        counterparty: input.from,
        asset: input.assetCode,
        amount: input.amount,
      },
    );
    if (!existing.ok) return existing;
    if (existing.value !== null) {
      return ok({
        hash: existing.value,
        from: input.from,
        assetCode: input.assetCode,
        amount: input.amount,
      });
    }
  }

  try {
    const source = await gateway.loadAccount(input.issuer);
    const builder = new TransactionBuilder(
      new Account(input.issuer, source.sequenceNumber()),
      { fee: BASE_FEE, networkPassphrase },
    ).addOperation(
      Operation.clawback({
        asset,
        amount: formatUnits(input.amount),
        from: input.from,
      }),
    );

    if (hasMemo) builder.addMemo(memoFor(memo));

    const transaction = builder.setTimeout(30).build();
    transaction.sign(input.signer);
    const response = await gateway.submitTransaction(transaction);

    return ok({
      hash: response.hash,
      from: input.from,
      assetCode: input.assetCode,
      amount: input.amount,
    });
  } catch (error) {
    return err(new AppError('CHAIN', 'Failed to submit clawback', error));
  }
}
