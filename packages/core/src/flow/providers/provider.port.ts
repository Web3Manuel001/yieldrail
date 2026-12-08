import type { AppError } from '../../shared/errors';
import type { Result } from '../../shared/result';
import type {
  ProviderFetchPositionsInput,
  ProviderFetchTransactionsInput,
  ProviderProduct,
  ProviderPosition,
  ProviderRedeemInput,
  ProviderRedeemResult,
  ProviderSubscribeInput,
  ProviderSubscribeResult,
  ProviderTx,
} from './provider.types';

/**
 * Read side of a yield provider: positions and transactions for Books
 * ingestion and reconciliation. Implemented by every provider adapter;
 * every response item carries `providerId` and the `simulated` label so a
 * simulation can never be mistaken for real fund shares.
 */
export interface ProviderReaderPort {
  /** Registry key; echoed on every response item as `providerId`. */
  readonly id: string;
  /** True when this provider is a simulation, never real fund shares. */
  readonly simulated: boolean;
  fetchPositions(
    input?: ProviderFetchPositionsInput,
  ): Promise<Result<ProviderPosition[], AppError>>;
  fetchTransactions(
    input?: ProviderFetchTransactionsInput,
  ): Promise<Result<ProviderTx[], AppError>>;
}

/**
 * Write side of a yield provider — the distribution seam Flow apps offer
 * end investors on top of the read side. Additive evolution only: new
 * methods may be added with reviewer approval; existing signatures and
 * semantics never change.
 */
export interface YieldProviderPort extends ProviderReaderPort {
  listProducts(): Promise<Result<ProviderProduct[], AppError>>;
  subscribe(
    input: ProviderSubscribeInput,
  ): Promise<Result<ProviderSubscribeResult, AppError>>;
  redeem(
    input: ProviderRedeemInput,
  ): Promise<Result<ProviderRedeemResult, AppError>>;
}
