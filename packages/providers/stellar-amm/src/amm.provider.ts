import type { Keypair } from '@stellar/stellar-sdk';
import {
  AppError,
  err,
  ok,
  parseUnits,
  type ProviderFetchPositionsInput,
  type ProviderFetchTransactionsInput,
  type ProviderPosition,
  type ProviderRedeemInput,
  type ProviderRedeemResult,
  type ProviderSubscribeInput,
  type ProviderSubscribeResult,
  type ProviderTx,
  type Result,
  type YieldProviderPort,
} from '@yieldrail/core';
import type { HorizonGateway } from '@yieldrail/stellar';

import { depositBounds, withdrawBounds } from './bounds';
import { investorMismatch, unknownProduct } from './guards';
import { USD_STABLE_PAR_NUMERAIRE, type NumeraireRule } from './pool-nav';
import {
  readLpSharesBalance,
  readPoolState,
  readPositions,
  readProduct,
  readTransactions,
} from './read';
import { createReplayGate, legFingerprint } from './replay';
import {
  submitDeposit,
  submitWithdraw,
  toRedeemResult,
  toSubscribeResult,
} from './write';
import type { PoolMapContext } from './map';

export const AMM_PROVIDER_ID = 'stellar-amm';

/** Default slippage tolerance: 50 bps (0.5%). */
const DEFAULT_TOLERANCE_BPS = 50n;

export interface StellarAmmProviderOptions {
  readonly gateway: HorizonGateway;
  readonly networkPassphrase: string;
  /** The LP account that owns the shares this adapter reports. */
  readonly signer: Keypair;
  readonly poolId: string;
  /** Investor the LP account belongs to; requests for others are rejected. */
  readonly investorId: string;
  readonly providerId?: string;
  /** Product id for the pool; defaults to the pool id. */
  readonly productId?: string;
  readonly toleranceBps?: bigint;
  /** Rule valuing both reserves; default USD-stable par (pool-nav.ts). */
  readonly numeraire?: NumeraireRule;
}

/**
 * Real Stellar AMM provider: LP share balance is the position, pool NAV is
 * the numeraire value of BOTH reserves ÷ total shares (integer math, round
 * down; USD-stable par rule — see pool-nav.ts), and subscribe/redeem are
 * native liquidity_pool_deposit / liquidity_pool_withdraw legs made
 * idempotent by memo. Nothing here is simulated.
 */
export function createStellarAmmProvider(
  options: StellarAmmProviderOptions,
): YieldProviderPort {
  const providerId = options.providerId ?? AMM_PROVIDER_ID;
  const productId = options.productId ?? options.poolId;
  const toleranceBps = options.toleranceBps ?? DEFAULT_TOLERANCE_BPS;
  const numeraire = options.numeraire ?? USD_STABLE_PAR_NUMERAIRE;
  const source = options.signer.publicKey();
  const context: PoolMapContext = {
    providerId,
    poolId: options.poolId,
    investorId: options.investorId,
    numeraire,
  };
  const replays = createReplayGate<
    ProviderSubscribeResult | ProviderRedeemResult
  >();

  const checkInvestor = (investorId: string): AppError | null =>
    investorMismatch(investorId, options.investorId);

  const checkProduct = (id: string): AppError | null =>
    unknownProduct(id, productId);

  return {
    id: providerId,
    simulated: false,

    async listProducts() {
      const product = await readProduct({
        gateway: options.gateway,
        poolId: options.poolId,
        providerId,
        productId,
        numeraire,
      });
      if (!product.ok) return product;
      return ok([product.value]);
    },

    async fetchPositions(input: ProviderFetchPositionsInput = {}) {
      return readPositions({
        gateway: options.gateway,
        context,
        account: source,
        filter: input,
      });
    },

    async fetchTransactions(input: ProviderFetchTransactionsInput = {}) {
      return readTransactions({
        gateway: options.gateway,
        context,
        account: source,
        filter: input,
      });
    },

    async subscribe(input: ProviderSubscribeInput) {
      const investor = checkInvestor(input.investorId);
      if (investor !== null) return err(investor);
      const product = checkProduct(input.productId);
      if (product !== null) return err(product);
      if (input.amountMinor <= 0n) {
        return err(new AppError('VALIDATION', 'amountMinor must be positive'));
      }

      const fingerprint = legFingerprint(
        'subscribe',
        input.investorId,
        input.productId,
        input.amountMinor,
      );
      const gate = replays.lookup(input.idempotencyKey, fingerprint);
      if (!gate.ok) return gate;
      if (gate.value !== null) return ok(gate.value as ProviderSubscribeResult);

      const pool = await readPoolState(options.gateway, options.poolId);
      if (!pool.ok) return pool;
      let bounds;
      try {
        bounds = depositBounds(pool.value, input.amountMinor, toleranceBps);
      } catch (error) {
        return err(
          new AppError('VALIDATION', 'Cannot compute deposit bounds', error),
        );
      }

      const leg = await submitDeposit({
        gateway: options.gateway,
        networkPassphrase: options.networkPassphrase,
        source,
        signer: options.signer,
        poolId: options.poolId,
        bounds,
        memo: input.idempotencyKey,
      });
      if (!leg.ok) return leg;

      const result = toSubscribeResult({
        providerId,
        productId: input.productId,
        leg: leg.value,
      });
      replays.remember(input.idempotencyKey, fingerprint, result);
      return ok(result);
    },

    async redeem(input: ProviderRedeemInput) {
      const investor = checkInvestor(input.investorId);
      if (investor !== null) return err(investor);
      const product = checkProduct(input.productId);
      if (product !== null) return err(product);
      if (input.sharesMinor <= 0n) {
        return err(new AppError('VALIDATION', 'sharesMinor must be positive'));
      }

      const fingerprint = legFingerprint(
        'redeem',
        input.investorId,
        input.productId,
        input.sharesMinor,
      );
      const gate = replays.lookup(input.idempotencyKey, fingerprint);
      if (!gate.ok) return gate;
      if (gate.value !== null) return ok(gate.value as ProviderRedeemResult);

      const held = await readLpSharesBalance(
        options.gateway,
        source,
        options.poolId,
      );
      if (!held.ok) return held;
      let heldMinor = 0n;
      try {
        heldMinor = held.value === null ? 0n : parseUnits(held.value);
      } catch (error) {
        return err(
          new AppError('VALIDATION', 'LP share balance is invalid', error),
        );
      }
      if (input.sharesMinor > heldMinor) {
        return err(
          new AppError(
            'VALIDATION',
            `Insufficient shares: holds ${heldMinor}, requested ${input.sharesMinor}`,
          ),
        );
      }

      const pool = await readPoolState(options.gateway, options.poolId);
      if (!pool.ok) return pool;
      let bounds;
      try {
        bounds = withdrawBounds(pool.value, input.sharesMinor, toleranceBps);
      } catch (error) {
        return err(
          new AppError('VALIDATION', 'Cannot compute withdraw bounds', error),
        );
      }

      const leg = await submitWithdraw({
        gateway: options.gateway,
        networkPassphrase: options.networkPassphrase,
        source,
        signer: options.signer,
        poolId: options.poolId,
        shares: input.sharesMinor,
        bounds,
        memo: input.idempotencyKey,
      });
      if (!leg.ok) return leg;

      const result = toRedeemResult({
        providerId,
        productId: input.productId,
        leg: leg.value,
      });
      replays.remember(input.idempotencyKey, fingerprint, result);
      return ok(result);
    },
  };
}
