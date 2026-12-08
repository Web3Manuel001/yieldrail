import type { Stroops } from '../money/money';
import type { AppError } from '../shared/errors';
import type { Result } from '../shared/result';

export interface PostSubscribeLedgerInput {
  readonly orderId: string;
  readonly investorId: string;
  readonly productId: string;
  readonly usdcAmountMinor: Stroops;
  readonly sharesMinor: Stroops;
  /** Accounting effective date (YYYY-MM-DD). */
  readonly effectiveDate: string;
}

export interface PostRedeemLedgerInput {
  readonly orderId: string;
  readonly investorId: string;
  readonly productId: string;
  /** USDC paid out to the investor. */
  readonly usdcAmountMinor: Stroops;
  /** USTBL shares burned from the investor. */
  readonly sharesMinor: Stroops;
  /** Accounting effective date (YYYY-MM-DD). */
  readonly effectiveDate: string;
}

/** Ledger boundary for order settlement. */
export interface LedgerPort {
  /**
   * Two balanced legs: investor cash / issuer clearing in USDC, and investor
   * position / issuer clearing in USTBL. Must be idempotent per order.
   */
  postSubscribe(
    input: PostSubscribeLedgerInput,
  ): Promise<Result<void, AppError>>;

  /**
   * Reverse of a subscription: burn the investor position and pay out cash.
   * Must be idempotent per order.
   */
  postRedeem(input: PostRedeemLedgerInput): Promise<Result<void, AppError>>;

  /** Posted position balance in Stroops for one investor and asset. */
  getPosition(
    investorId: string,
    asset: string,
  ): Promise<Result<Stroops, AppError>>;
}
