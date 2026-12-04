import {
  AppError,
  err,
  ok,
  type ChainPayment,
  type ChainPort,
  type MemoExpectation,
  type Result,
  type Stroops,
  type TxStatus,
} from '@yieldrail/core';
import type { Keypair } from '@stellar/stellar-sdk';

import type { HorizonGateway } from './gateway';
import { authorizeTrustline } from './operations/authorize-trustline';
import { clawback as clawbackOperation } from './operations/clawback';
import { findSuccessfulPaymentByMemo } from './operations/find-memo-payment';
import { getBalance as getBalanceOperation } from './operations/get-balance';
import { getTransactionStatus as getTransactionStatusOperation } from './operations/get-transaction-status';
import { submitPayment as submitPaymentOperation } from './operations/submit-payment';

export interface StellarChainAdapterConfig {
  gateway: HorizonGateway;
  networkPassphrase: string;
  issuer: string;
  signer: Keypair;
  /** Optional per-asset issuer overrides (for example mock USDC). */
  assetIssuers?: Readonly<Record<string, string>>;
  /** Optional per-source payment signers (for example the investor account). */
  signers?: Readonly<Record<string, Keypair>>;
}

/**
 * ChainPort adapter. Trustline authorization, payments, clawbacks, balances,
 * transaction status, and memo lookups are implemented; streaming lands later.
 */
export class StellarChainAdapter implements ChainPort {
  constructor(private readonly config: StellarChainAdapterConfig) {}

  async authorizeTrustline(
    investor: string,
    asset: string,
  ): Promise<Result<string, AppError>> {
    const result = await authorizeTrustline(
      this.config.gateway,
      this.config.networkPassphrase,
      {
        issuer: this.config.issuer,
        signer: this.config.signer,
        investor,
        assetCode: asset,
      },
    );

    if (!result.ok) return result;
    return ok(result.value.hash);
  }

  async submitPayment(
    from: string,
    to: string,
    asset: string,
    amount: Stroops,
    memo?: string,
  ): Promise<Result<string, AppError>> {
    const signer = this.paymentSigner(from);
    if (signer === undefined) {
      return err(
        new AppError('VALIDATION', `No signer configured for payment source ${from}`),
      );
    }

    const result = await submitPaymentOperation(
      this.config.gateway,
      this.config.networkPassphrase,
      {
        source: from,
        signer,
        destination: to,
        assetCode: asset,
        assetIssuer: this.assetIssuer(asset),
        amount,
        ...(memo === undefined ? {} : { memo }),
      },
    );

    if (!result.ok) return result;
    return ok(result.value.hash);
  }

  async clawback(
    from: string,
    asset: string,
    amount: Stroops,
    memo?: string,
  ): Promise<Result<string, AppError>> {
    const issuer = this.assetIssuer(asset);
    if (this.config.signer.publicKey() !== issuer) {
      return err(
        new AppError('VALIDATION', `Issuer cannot claw back ${asset}`),
      );
    }

    const result = await clawbackOperation(
      this.config.gateway,
      this.config.networkPassphrase,
      {
        issuer,
        signer: this.config.signer,
        from,
        assetCode: asset,
        amount,
        ...(memo === undefined ? {} : { memo }),
      },
    );

    if (!result.ok) return result;
    return ok(result.value.hash);
  }

  async getBalance(
    account: string,
    asset: string,
  ): Promise<Result<Stroops, AppError>> {
    return getBalanceOperation(this.config.gateway, {
      account,
      assetCode: asset,
      assetIssuer: this.assetIssuer(asset),
    });
  }

  async getTransactionStatus(
    txHash: string,
  ): Promise<Result<TxStatus, AppError>> {
    return getTransactionStatusOperation(this.config.gateway, txHash);
  }

  async findPaymentByMemo(
    from: string,
    memo: string,
    expect?: MemoExpectation,
  ): Promise<Result<string | null, AppError>> {
    return findSuccessfulPaymentByMemo(this.config.gateway, from, memo, expect);
  }

  streamPayments(_handler: (payment: ChainPayment) => void): { stop(): void } {
    return { stop: () => undefined };
  }

  private assetIssuer(asset: string): string {
    return this.config.assetIssuers?.[asset] ?? this.config.issuer;
  }

  private paymentSigner(source: string): Keypair | undefined {
    const configured = this.config.signers?.[source];
    if (configured !== undefined) return configured;
    return this.config.signer.publicKey() === source
      ? this.config.signer
      : undefined;
  }
}
