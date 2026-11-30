/**
 * Response DTOs mirrored from the REST API. The web app never imports
 * `@yieldrail/core` — these types are the contract, and every money field
 * is an integer-minor string (1e7) exactly as the API returns it.
 */

export type Tier = 'retail' | 'accredited';

export interface EligibilityDto {
  readonly investorId: string;
  readonly productId: string;
  readonly walletAddress: string;
  readonly jurisdiction: string;
  readonly tier: Tier;
  readonly eligibleAt: string;
}

export interface OnboardResponse {
  readonly eligibility: EligibilityDto;
  readonly authorizationTxHash: string;
}

export interface PositionDto {
  readonly productId: string;
  readonly sharesMinor: string;
  readonly navScaled: string;
  readonly valueMinor: string;
  readonly remainderMinor: string;
}

export interface PositionsResponse {
  readonly investorId: string;
  readonly positions: readonly PositionDto[];
}

export interface SweepRuleDto {
  readonly id: string;
  readonly investorId: string;
  readonly productId: string;
  readonly keepIdleMinor: string;
  readonly minSweepMinor: string;
  readonly enabled: boolean;
}

export type SweepOutcomeDto =
  | {
      readonly ruleId: string;
      readonly status: 'subscribed';
      readonly orderId: string;
      readonly replayed: boolean;
      readonly balanceMinor: string;
      readonly usdcAmountMinor: string;
    }
  | {
      readonly ruleId: string;
      readonly status: 'skipped';
      readonly reason: string;
    }
  | {
      readonly ruleId: string;
      readonly status: 'failed';
      readonly code: string;
      readonly message: string;
    };

/** Most recent sweep tick; `null` until the scheduler has run once. */
export interface SweepTickDto {
  readonly runId: string;
  readonly at: string;
  readonly outcomes: readonly SweepOutcomeDto[];
}

export interface SweepsResponse {
  readonly rules: readonly SweepRuleDto[];
  readonly lastTick: SweepTickDto | null;
}

export type OrderKind = 'subscribe' | 'redeem';

export type OrderStatus =
  | 'PENDING'
  | 'COLLECTING'
  | 'MINTING'
  | 'BURNING'
  | 'PAYING'
  | 'SETTLED'
  | 'FAILED'
  | 'REFUNDED'
  | 'SUSPENSE';

export interface OrderDto {
  readonly id: string;
  readonly idempotencyKey: string;
  readonly investorId: string;
  readonly productId: string;
  readonly kind: OrderKind;
  readonly status: OrderStatus;
  readonly usdcAmountMinor: string;
  readonly sharesMinor: string;
  readonly navScaled: string;
  readonly remainderMinor: string;
  readonly collectTxHash: string | null;
  readonly mintTxHash: string | null;
  readonly refundTxHash: string | null;
  readonly burnTxHash: string | null;
  readonly payoutTxHash: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface OrderResponse {
  readonly order: OrderDto;
}

/** Placeholder until Task 7 ships the real reconciliation endpoint. */
export interface ReconciliationDto {
  readonly available: boolean;
  readonly note: string;
}
