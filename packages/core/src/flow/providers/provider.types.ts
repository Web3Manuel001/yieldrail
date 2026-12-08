/**
 * Normalized provider model — the common shape every yield provider (demo
 * fund, Stellar AMM, future issuers) is mapped into so Flow can subscribe/
 * redeem through one seam and Books can ingest positions and transactions
 * without per-provider adapters. Money is always bigint minor units (1e7).
 */

/** One investor's holding in one product, as reported by a provider. */
export interface ProviderPosition {
  /** Registry key of the provider that reported this position. */
  readonly providerId: string;
  readonly investorId: string;
  readonly productId: string;
  /** Shares held, in minor units. */
  readonly sharesMinor: bigint;
  /** Position value in minor units of the product's cash asset. */
  readonly valueMinor: bigint;
  /** True when the provider is a simulation — never real fund shares. */
  readonly simulated: boolean;
}

/** The two money movements a provider can report. */
export type ProviderTxKind = 'subscribe' | 'redeem';

/** One normalized money movement reported by a provider. */
export interface ProviderTx {
  readonly providerId: string;
  /** Provider-side transaction id (chain hash for on-chain providers). */
  readonly txId: string;
  readonly kind: ProviderTxKind;
  readonly investorId: string;
  readonly productId: string;
  /** Cash exchanged, minor units of the product's cash asset. */
  readonly amountMinor: bigint;
  /** Shares moved, minor units. */
  readonly sharesMinor: bigint;
  /** ISO-8601 UTC instant the movement occurred. */
  readonly occurredAt: string;
  /** True when the provider is a simulation — never real fund shares. */
  readonly simulated: boolean;
}

/** A product a provider offers. */
export interface ProviderProduct {
  readonly providerId: string;
  readonly productId: string;
  readonly name: string;
  /** True when the product is served by a simulation. */
  readonly simulated: boolean;
  /**
   * Current NAV per share in minor units of the product's cash asset,
   * integer math, round down. Optional; absent when the provider does not
   * report a NAV.
   */
  readonly navMinor?: bigint;
}

export interface ProviderSubscribeInput {
  readonly investorId: string;
  readonly productId: string;
  /** Cash to invest, minor units. Idempotency compares THIS input. */
  readonly amountMinor: bigint;
  /** Idempotency key; a replay returns the original result, never re-buys. */
  readonly idempotencyKey: string;
}

export interface ProviderSubscribeResult {
  readonly providerId: string;
  readonly txId: string;
  readonly productId: string;
  /** Shares held after the subscription. */
  readonly sharesMinor: bigint;
  readonly simulated: boolean;
}

export interface ProviderRedeemInput {
  readonly investorId: string;
  readonly productId: string;
  /** Shares to sell, minor units. Idempotency compares THIS input. */
  readonly sharesMinor: bigint;
  /** Idempotency key; a replay returns the original result, never re-sells. */
  readonly idempotencyKey: string;
}

export interface ProviderRedeemResult {
  readonly providerId: string;
  readonly txId: string;
  readonly productId: string;
  /** Cash returned, minor units of the product's cash asset. */
  readonly amountMinor: bigint;
  readonly simulated: boolean;
}

export interface ProviderFetchPositionsInput {
  readonly investorId?: string;
  readonly productId?: string;
}

export interface ProviderFetchTransactionsInput {
  readonly investorId?: string;
  readonly productId?: string;
  /** Only movements at or after this ISO-8601 instant. */
  readonly since?: string;
}
